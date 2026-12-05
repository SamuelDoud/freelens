// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

package gateway

import (
	"context"
	"errors"
	"log"
	"maps"
	"net/http"
	"strconv"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/tools/cache"

	"freelens-rows/podrows"

	"freelens-server/internal/auth"
	"freelens-server/internal/metrics"
)

// Rows is the shared Pods rows cache of one gateway replica: one informer for every user, whose
// rows each user sees only for the namespaces where the API server lets them list (or watch) pods.
type Rows struct {
	stream   *podrows.Stream
	informer cache.SharedIndexInformer
	// nsInformer lists the namespaces; the rows do not wait for it, and without the right to list them
	// it never syncs and the namespaces of the pods are used.
	nsInformer cache.SharedIndexInformer
	synced     chan struct{}
	// recheck is how often an open stream asks again where its user may watch pods: a change ends
	// the stream, and the client loads its rows again.
	recheck time.Duration
	// namespaces are the names of the cluster's namespaces, and whether they are known: a user may
	// see rows in a namespace that has no pods yet. Until they are known, and where the gateway may
	// not list namespaces, the namespaces of the pods stand for them.
	namespaces func() (names []string, known bool)
}

// candidates are the namespaces the access of a user is asked about.
func (r *Rows) candidates() []string {
	if r.namespaces != nil {
		if names, known := r.namespaces(); known {
			return names
		}
	}
	return r.stream.Namespaces()
}

func NewRows(client kubernetes.Interface, recheck time.Duration) *Rows {
	s := podrows.NewStream()
	lw := cache.NewListWatchFromClient(client.CoreV1().RESTClient(), "pods", metav1.NamespaceAll, fields.Everything())
	inf := cache.NewSharedIndexInformer(lw, &corev1.Pod{}, 0, cache.Indexers{})
	_ = inf.SetTransform(s.Transform)
	_, _ = inf.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(o any) { s.Upsert(o.(*corev1.Pod)) },
		UpdateFunc: func(_, o any) { s.Upsert(o.(*corev1.Pod)) },
		DeleteFunc: func(o any) {
			if t, ok := o.(cache.DeletedFinalStateUnknown); ok {
				o = t.Obj
			}
			if p, ok := o.(*corev1.Pod); ok {
				s.Remove(p)
			}
		},
	})
	// Only the names: a namespace carries labels and annotations the gateway has no use for.
	nsLW := cache.NewListWatchFromClient(client.CoreV1().RESTClient(), "namespaces", metav1.NamespaceAll, fields.Everything())
	nsInf := cache.NewSharedIndexInformer(nsLW, &corev1.Namespace{}, 0, cache.Indexers{})
	_ = nsInf.SetTransform(func(o any) (any, error) {
		if ns, ok := o.(*corev1.Namespace); ok {
			return &corev1.Namespace{ObjectMeta: metav1.ObjectMeta{Name: ns.Name, ResourceVersion: ns.ResourceVersion}}, nil
		}
		return o, nil
	})
	return &Rows{
		stream: s, informer: inf, nsInformer: nsInf, synced: make(chan struct{}), recheck: recheck,
		namespaces: func() ([]string, bool) { return nsInf.GetStore().ListKeys(), nsInf.HasSynced() },
	}
}

// Run fills the cache and sends a batch of changes every 100 ms until ctx ends.
func (r *Rows) Run(ctx context.Context) {
	go r.informer.Run(ctx.Done())
	if r.nsInformer != nil {
		go r.nsInformer.Run(ctx.Done())
	}
	if !cache.WaitForCacheSync(ctx.Done(), r.informer.HasSynced) {
		return
	}
	r.stream.Flush()
	log.Printf("rows: synced %d pods", r.stream.Len())
	close(r.synced)
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.stream.Flush()
			metrics.Rows.Set(float64(r.stream.Len()))
		}
	}
}

func (r *Rows) Synced() bool {
	select {
	case <-r.synced:
		return true
	default:
		return false
	}
}

// errNoNamespaces: the user may list pods in no namespace that has any. The client then uses its
// own lists, which say so.
var errNoNamespaces = errors.New("the user may see the pods of no namespace")

// access is where a user may see rows: everywhere (a nil filter), or in a set of namespaces.
type access struct {
	all     bool
	allowed map[string]bool
}

func (a access) filter() podrows.Filter {
	if a.all {
		return nil
	}
	allowed := a.allowed
	return func(ns string) bool { return allowed[ns] }
}

func (a access) equal(b access) bool {
	return a.all == b.all && maps.Equal(a.allowed, b.allowed)
}

func (g *Gateway) rowsAccess(ctx context.Context, user *auth.User, verb string) (access, error) {
	all, allowed, err := g.authz.AllowedNamespaces(ctx, user, verb, "", "pods", g.rows.candidates())
	if err != nil {
		return access{}, err
	}
	a := access{all: all, allowed: allowed}
	if !all && len(allowed) == 0 {
		return a, errNoNamespaces
	}
	return a, nil
}

// unavailableStatus tells the desktop app to use its own lists, as its local rows service does.
const unavailableStatus = http.StatusNotImplemented

func (g *Gateway) serveRows(w http.ResponseWriter, r *http.Request, watch bool) {
	rec := &statusRecorder{ResponseWriter: w}
	defer func() { metrics.Requests.WithLabelValues("rows", strconv.Itoa(rec.code())).Inc() }()
	w = rec
	if g.rows == nil {
		writeStatus(w, unavailableStatus, "NotImplemented", "the shared rows are not enabled on this Freelens server")
		return
	}
	user, err := g.authn.Authenticate(r)
	if err != nil {
		writeAuthError(w, err)
		return
	}
	select {
	case <-g.rows.synced:
	case <-r.Context().Done():
		return
	}
	verb := "list"
	if watch {
		verb = "watch"
	}
	a, err := g.rowsAccess(r.Context(), user, verb)
	if errors.Is(err, errNoNamespaces) {
		writeStatus(w, unavailableStatus, "NotImplemented", err.Error())
		return
	}
	if err != nil {
		writeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", "access review failed: "+err.Error())
		return
	}
	if !watch {
		podrows.ServeSnapshot(w, g.rows.stream, a.filter())
		return
	}

	metrics.ActiveWatches.Inc()
	metrics.RowsSubscribers.Inc()
	defer metrics.ActiveWatches.Dec()
	defer metrics.RowsSubscribers.Dec()
	stop := make(chan struct{})
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go g.watchRowsAccess(ctx, user, auth.BearerToken(r), a, stop)
	podrows.ServeWatch(w, r, g.rows.stream, a.filter(), stop)
}

// watchRowsAccess closes stop when the stream should end: its user's token was revoked or its access
// changed, or its connection reached its age, or the gateway drains. The client then loads the rows
// again, on a connection that may reach another replica. A token is reviewed again with each check,
// and the answer is as old as the authentication cache allows.
func (g *Gateway) watchRowsAccess(ctx context.Context, user *auth.User, token string, a access, stop chan struct{}) {
	var deadline <-chan time.Time
	if left, ok := remaining(ctx); left != 0 || ok {
		timer := time.NewTimer(max(left, g.cfg.ConnectionAgeGrace))
		defer timer.Stop()
		deadline = timer.C
	}
	t := time.NewTicker(g.rows.recheck)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-g.draining:
			close(stop)
			return
		case <-deadline:
			close(stop)
			return
		case <-t.C:
			if token != "" {
				if _, err := g.authn.ReviewToken(ctx, token); errors.Is(err, auth.ErrUnauthenticated) {
					close(stop)
					return
				}
			}
			now, err := g.rowsAccess(ctx, user, "watch")
			if err != nil && !errors.Is(err, errNoNamespaces) {
				// Asked again at the next tick; the stream goes on meanwhile.
				continue
			}
			if !now.equal(a) {
				close(stop)
				return
			}
		}
	}
}

func writeAuthError(w http.ResponseWriter, err error) {
	if errors.Is(err, auth.ErrUnauthenticated) {
		writeStatus(w, http.StatusUnauthorized, "Unauthorized", "Unauthorized")
		return
	}
	writeStatus(w, http.StatusServiceUnavailable, "ServiceUnavailable", "token review failed: "+err.Error())
}
