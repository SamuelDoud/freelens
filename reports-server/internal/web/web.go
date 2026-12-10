// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package web serves the report form, the API the app and the form post to, and the admin pages
// where reports are read.
package web

import (
	"bytes"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"io/fs"
	"log"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"freelens-reports/internal/limit"
	"freelens-reports/internal/pow"
	"freelens-reports/internal/report"
	"freelens-reports/internal/store"
)

//go:embed templates/*.html
var templateFiles embed.FS

//go:embed static
var staticFiles embed.FS

// MaxBody is the largest request body the API reads.
const MaxBody = 256 << 10

const pageSize = 50

// Config is what the server needs.
type Config struct {
	BasePath      string
	AdminUser     string
	AdminPassword string

	Store      *store.Store
	Verifier   *pow.Verifier
	ClientKeys *limit.ClientKeys
	Metrics    *Metrics
	Now        func() time.Time

	// Per client: challenges, reports, failed admin logins
	ChallengesPerClient *limit.Limiter
	ReportsPerClient    *limit.Limiter
	LoginFailures       *limit.Limiter
	// In total, under the key "all"
	ChallengesInTotal *limit.Limiter
	ReportsInTotal    *limit.Limiter
}

type server struct {
	Config
	templates *template.Template
}

const contentSecurityPolicy = "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"

// Handler serves everything under the base path.
func Handler(config Config) (http.Handler, error) {
	templates, err := template.New("").Funcs(template.FuncMap{
		"time": func(t time.Time) string { return t.UTC().Format("2006-01-02 15:04 UTC") },
		"kib":  func(n int64) string { return fmt.Sprintf("%.1f KiB", float64(n)/1024) },
		"json": func(raw json.RawMessage) string {
			var out bytes.Buffer
			if json.Indent(&out, raw, "", "  ") != nil {
				return string(raw)
			}
			return out.String()
		},
		"lines": func(lines []string) string { return strings.Join(lines, "\n") },
		"deref": func(n *int64) string {
			if n == nil {
				return "–"
			}
			return strconv.FormatInt(*n, 10)
		},
	}).ParseFS(templateFiles, "templates/*.html")
	if err != nil {
		return nil, err
	}
	s := &server{Config: config, templates: templates}
	static, err := fs.Sub(staticFiles, "static")
	if err != nil {
		return nil, err
	}
	base := strings.TrimRight(config.BasePath, "/")

	mux := http.NewServeMux()
	mux.HandleFunc("GET "+base, s.form)
	mux.HandleFunc("GET "+base+"/{$}", s.form)
	mux.Handle("GET "+base+"/static/", http.StripPrefix(base+"/static/", http.FileServerFS(static)))
	mux.HandleFunc("GET "+base+"/healthz", func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "ok\n") })
	mux.HandleFunc("GET "+base+"/api/challenge", s.challenge)
	mux.HandleFunc("POST "+base+"/api", s.submit)
	mux.HandleFunc("GET "+base+"/admin", s.admin(s.list))
	mux.HandleFunc("GET "+base+"/admin/r/{id}", s.admin(s.show))
	mux.HandleFunc("POST "+base+"/admin/r/{id}/delete", s.admin(s.delete))

	return withHeaders(mux), nil
}

func withHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", contentSecurityPolicy)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		next.ServeHTTP(w, r)
	})
}

type apiError struct {
	Error string `json:"error"`
	Code  string `json:"code"`
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(value)
}

func (s *server) refuse(w http.ResponseWriter, status int, code, message string, retryAfter time.Duration) {
	s.Metrics.Reject(code)
	if retryAfter > 0 {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(retryAfter.Seconds()))))
	}
	writeJSON(w, status, apiError{Error: message, Code: code})
}

func (s *server) challenge(w http.ResponseWriter, r *http.Request) {
	if ok, wait := s.ChallengesPerClient.Allow(s.ClientKeys.Key(r)); !ok {
		s.refuse(w, http.StatusTooManyRequests, "rate-limited", "Too many requests from this address.", wait)
		return
	}
	if ok, wait := s.ChallengesInTotal.Allow("all"); !ok {
		s.refuse(w, http.StatusServiceUnavailable, "busy", "The receiver is busy; try again later.", wait)
		return
	}
	issued, err := s.Verifier.Issue()
	if err != nil {
		s.refuse(w, http.StatusInternalServerError, "internal", "Cannot issue a challenge.", 0)
		return
	}
	s.Metrics.Challenges.Add(1)
	writeJSON(w, http.StatusOK, issued)
}

func (s *server) submit(w http.ResponseWriter, r *http.Request) {
	mediaType, _, _ := strings.Cut(r.Header.Get("Content-Type"), ";")
	if strings.TrimSpace(strings.ToLower(mediaType)) != "application/json" {
		s.refuse(w, http.StatusUnsupportedMediaType, "media-type", "Send the report as application/json.", 0)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			s.refuse(w, http.StatusRequestEntityTooLarge, "too-large", fmt.Sprintf("A report may have at most %d KiB.", MaxBody>>10), 0)
		} else {
			s.refuse(w, http.StatusBadRequest, "read", "The body could not be read.", 0)
		}
		return
	}
	if ok, wait := s.ReportsPerClient.Allow(s.ClientKeys.Key(r)); !ok {
		s.refuse(w, http.StatusTooManyRequests, "rate-limited", "Too many reports from this address.", wait)
		return
	}
	switch err := s.Verifier.Verify(r.Header.Get("X-Freelens-Challenge"), r.Header.Get("X-Freelens-Nonce"), body); {
	case errors.Is(err, pow.ErrExpired):
		s.refuse(w, http.StatusBadRequest, "challenge-expired", "The challenge expired; ask for a new one.", 0)
		return
	case errors.Is(err, pow.ErrBusy):
		s.refuse(w, http.StatusServiceUnavailable, "busy", "The receiver is busy; try again later.", time.Minute)
		return
	case err != nil:
		s.refuse(w, http.StatusBadRequest, "proof-of-work", err.Error(), 0)
		return
	}
	parsed, err := report.Parse(body)
	if err != nil {
		s.refuse(w, http.StatusBadRequest, "invalid", err.Error(), 0)
		return
	}
	if ok, wait := s.ReportsInTotal.Allow("all"); !ok {
		s.refuse(w, http.StatusServiceUnavailable, "busy", "The receiver takes no more reports today.", wait)
		return
	}
	id, err := s.Store.Add(parsed)
	if errors.Is(err, store.ErrFull) {
		s.refuse(w, http.StatusServiceUnavailable, "full", "The receiver cannot keep a report this large.", 0)
		return
	}
	if err != nil {
		log.Printf("store: %v", err)
		s.refuse(w, http.StatusInternalServerError, "internal", "The report could not be stored.", 0)
		return
	}
	s.Metrics.Accepted.Add(1)
	writeJSON(w, http.StatusCreated, map[string]string{"id": id})
}

func (s *server) render(w http.ResponseWriter, status int, name string, data any) {
	var out bytes.Buffer
	if err := s.templates.ExecuteTemplate(&out, name, data); err != nil {
		log.Printf("template %s: %v", name, err)
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	w.Write(out.Bytes())
}

func (s *server) form(w http.ResponseWriter, r *http.Request) {
	description := r.URL.Query().Get("description")
	if len(description) > report.MaxDescription {
		description = description[:report.MaxDescription]
	}
	s.render(w, http.StatusOK, "form.html", map[string]any{
		"Base":        s.BasePath,
		"Description": description,
		"Version":     r.URL.Query().Get("version"),
	})
}

func sameHash(a, b string) bool {
	x, y := sha256.Sum256([]byte(a)), sha256.Sum256([]byte(b))
	return subtle.ConstantTimeCompare(x[:], y[:]) == 1
}

func (s *server) admin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.AdminPassword == "" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		user, password, ok := r.BasicAuth()
		if ok && sameHash(user, s.AdminUser) && sameHash(password, s.AdminPassword) {
			next(w, r)
			return
		}
		key := s.ClientKeys.Key(r)
		if ok {
			if allowed, wait := s.LoginFailures.Allow(key); !allowed {
				s.Metrics.Reject("login-locked")
				w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
				http.Error(w, "too many failed sign-ins", http.StatusTooManyRequests)
				return
			}
			s.Metrics.Reject("login")
		}
		w.Header().Set("WWW-Authenticate", `Basic realm="Freelens reports", charset="UTF-8"`)
		http.Error(w, "sign-in required", http.StatusUnauthorized)
	}
}

func (s *server) list(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	filter := store.Filter{Kind: query.Get("kind"), Version: query.Get("version")}
	page, _ := strconv.Atoi(query.Get("page"))
	if page < 1 {
		page = 1
	}
	reports, total := s.Store.List(filter, (page-1)*pageSize, pageSize)
	count, size := s.Store.Stats()
	pageLink := func(n int) string {
		values := url.Values{}
		if filter.Kind != "" {
			values.Set("kind", filter.Kind)
		}
		if filter.Version != "" {
			values.Set("version", filter.Version)
		}
		values.Set("page", strconv.Itoa(n))
		return s.BasePath + "/admin?" + values.Encode()
	}
	data := map[string]any{
		"Base": s.BasePath, "Reports": reports, "Total": total, "Filter": filter,
		"Count": count, "Size": size, "Page": page,
	}
	if page > 1 {
		data["Previous"] = pageLink(page - 1)
	}
	if page*pageSize < total {
		data["Next"] = pageLink(page + 1)
	}
	s.render(w, http.StatusOK, "admin-list.html", data)
}

func (s *server) show(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	asJSON := strings.HasSuffix(id, ".json")
	id = strings.TrimSuffix(id, ".json")
	stored, data, err := s.Store.Get(id)
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		log.Printf("store: %v", err)
		http.Error(w, "cannot read the report", http.StatusInternalServerError)
		return
	}
	if asJSON {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Disposition", fmt.Sprintf("attachment; filename=%q", id+".json"))
		w.Write(data)
		return
	}
	s.render(w, http.StatusOK, "admin-report.html", map[string]any{"Base": s.BasePath, "R": stored})
}

// sameOrigin holds for a form posted from these pages: a basic-auth session would otherwise let
// any site the admin visits post to them.
func sameOrigin(r *http.Request) bool {
	if origin := r.Header.Get("Origin"); origin != "" {
		parsed, err := url.Parse(origin)
		return err == nil && parsed.Host == r.Host
	}
	return r.Header.Get("Sec-Fetch-Site") == "same-origin"
}

func (s *server) delete(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r) {
		http.Error(w, "cross-site request refused", http.StatusForbidden)
		return
	}
	err := s.Store.Delete(r.PathValue("id"))
	if errors.Is(err, store.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		log.Printf("store: %v", err)
		http.Error(w, "cannot delete the report", http.StatusInternalServerError)
		return
	}
	http.Redirect(w, r, s.BasePath+"/admin", http.StatusSeeOther)
}
