// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package main

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"runtime"
	"runtime/debug"
	"time"

	authorizationv1 "k8s.io/api/authorization/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/cache"

	"freelens-rows/podrows"
)

// authorized checks the per-process token that Freelens's main process adds to every request it
// forwards, so that another local process cannot read the rows from the loopback port.
func authorized(token string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if token != "" && subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Rows-Token")), []byte(token)) != 1 {
			http.Error(w, "Forbidden", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func serve(s *podrows.Stream, ready <-chan struct{}, ln net.Listener, token string, storeLen func() int) {
	mux := http.NewServeMux()
	mux.HandleFunc("/rows", func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-ready:
		case <-r.Context().Done():
			return
		}
		podrows.ServeSnapshot(w, s, nil)
	})
	mux.HandleFunc("/rows/watch", func(w http.ResponseWriter, r *http.Request) {
		if podrows.ServeWatch(w, r, s, nil, nil) == podrows.EndedBehind {
			log.Printf("a /rows/watch reader fell behind; ending its stream so that it loads the rows again")
		}
	})
	mux.HandleFunc("/stats", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("gc") == "1" {
			runtime.GC()
			debug.FreeOSMemory()
		}
		var m runtime.MemStats
		runtime.ReadMemStats(&m)
		json.NewEncoder(w).Encode(map[string]any{
			"rows": s.Len(), "cached": storeLen(), "heapAlloc": m.HeapAlloc, "heapInuse": m.HeapInuse, "sys": m.Sys,
			"events": s.Events.Load(), "noopEvents": s.Noops.Load(), "msgs": s.Msgs.Load(),
			"deltaBytes": s.DeltaBytes.Load(),
		})
	})
	go func() {
		t := time.NewTicker(100 * time.Millisecond)
		for range t.C {
			s.Flush()
		}
	}()
	log.Fatal(http.Serve(ln, authorized(token, mux)))
}

// accessDeniedExitCode tells Freelens that this cluster cannot use the service: its lists then load
// full objects, which also work with access to some namespaces only.
const accessDeniedExitCode = 3

// mayListAndWatchAllPods asks the API server whether the user may list and watch pods in every
// namespace, which the cluster-wide informer needs. When the question itself fails, it answers yes:
// the informer then reports the real error.
func mayListAndWatchAllPods(cs kubernetes.Interface) bool {
	for _, verb := range []string{"list", "watch"} {
		review := &authorizationv1.SelfSubjectAccessReview{
			Spec: authorizationv1.SelfSubjectAccessReviewSpec{
				ResourceAttributes: &authorizationv1.ResourceAttributes{Verb: verb, Resource: "pods"},
			},
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		answer, err := cs.AuthorizationV1().SelfSubjectAccessReviews().Create(ctx, review, metav1.CreateOptions{})
		cancel()
		if err != nil {
			log.Printf("access review for %s pods failed: %v", verb, err)
			return true
		}
		if !answer.Status.Allowed {
			return false
		}
	}
	return true
}

func main() {
	// The connection comes from the environment, not from arguments, so that the token is not in the
	// process list: the URL of the app's local proxy for this cluster, its certificate (base64 PEM)
	// and the bearer token that proxy requires.
	server := os.Getenv("ROWS_SERVER")
	caData, _ := base64.StdEncoding.DecodeString(os.Getenv("ROWS_CA_DATA"))
	bearer := os.Getenv("ROWS_BEARER_TOKEN")
	token := os.Getenv("ROWS_SERVICE_TOKEN")
	if server == "" {
		log.Fatal("ROWS_SERVER is not set")
	}

	// The parent keeps our stdin open; when it exits, or closes the pipe, so do we.
	go func() {
		io.Copy(io.Discard, os.Stdin)
		os.Exit(0)
	}()

	s := podrows.NewStream()

	cfg := &rest.Config{
		Host:            server,
		BearerToken:     bearer,
		TLSClientConfig: rest.TLSClientConfig{CAData: caData},
		QPS:             -1,
		Burst:           -1,
		UserAgent:       "freelens-rows",
		// The API server is asked for Protobuf, which is smaller and cheaper to decode than JSON.
		ContentConfig: rest.ContentConfig{
			ContentType:        "application/vnd.kubernetes.protobuf",
			AcceptContentTypes: "application/vnd.kubernetes.protobuf,application/json",
		},
	}
	cs := kubernetes.NewForConfigOrDie(cfg)
	if !mayListAndWatchAllPods(cs) {
		log.Printf("the user may not list and watch pods in every namespace")
		os.Exit(accessDeniedExitCode)
	}
	lw := cache.NewListWatchFromClient(cs.CoreV1().RESTClient(), "pods", metav1.NamespaceAll, fields.Everything())
	inf := cache.NewSharedIndexInformer(lw, &corev1.Pod{}, 0, cache.Indexers{})
	inf.SetTransform(s.Transform)
	inf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(o any) { s.Upsert(o.(*corev1.Pod)) },
		UpdateFunc: func(_, o any) { s.Upsert(o.(*corev1.Pod)) },
		DeleteFunc: func(o any) {
			if t, ok := o.(cache.DeletedFinalStateUnknown); ok {
				o = t.Obj
			}
			s.Remove(o.(*corev1.Pod))
		},
	})

	// Listen first, so the parent gets the port at once: until the informer has synced, /rows waits.
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		log.Fatal(err)
	}
	synced := make(chan struct{})
	go func() {
		go inf.Run(make(chan struct{}))
		cache.WaitForCacheSync(make(chan struct{}), inf.HasSynced)
		time.Sleep(300 * time.Millisecond)
		s.Flush()
		log.Printf("synced: %d pods", s.Len())
		close(synced)
	}()
	fmt.Printf("freelens-rows listening on %s\n", ln.Addr().String())
	serve(s, synced, ln, token, func() int { return len(inf.GetStore().List()) })
}
