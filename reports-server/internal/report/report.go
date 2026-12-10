// Copyright (c) Freelens Authors. All rights reserved.
// Licensed under MIT License. See LICENSE in root directory for more information.

// Package report defines what a bug or crash report holds and checks what a client sent against
// it. Fields it does not know are dropped; fields it knows must have their type and stay within
// their size.
package report

import (
	"bytes"
	"encoding/json"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	Schema          = 1
	MaxDescription  = 8 << 10
	MaxEmail        = 254
	MaxLogLines     = 200
	MaxLogLine      = 600
	MaxRecentErrors = 5
	MaxRecentError  = 8 << 10
	MaxFeatures     = 4 << 10
	MaxShort        = 128
)

type App struct {
	Version   string `json:"version"`
	Electron  string `json:"electron,omitempty"`
	Chrome    string `json:"chrome,omitempty"`
	Node      string `json:"node,omitempty"`
	OS        string `json:"os"`
	OSRelease string `json:"osRelease,omitempty"`
	Arch      string `json:"arch,omitempty"`
}

type Crash struct {
	Process          string `json:"process"`
	Reason           string `json:"reason"`
	ExitCode         *int64 `json:"exitCode"`
	At               string `json:"at"`
	UptimeSeconds    *int64 `json:"uptimeSeconds,omitempty"`
	Count            int64  `json:"count"`
	RendererMemoryMb *int64 `json:"rendererMemoryMb,omitempty"`
	Native           *bool  `json:"native,omitempty"`
}

type Logs struct {
	Main  []string `json:"main,omitempty"`
	Frame []string `json:"frame,omitempty"`
}

type Redaction struct {
	Secrets        int64 `json:"secrets"`
	Identifiers    int64 `json:"identifiers"`
	TruncatedLines int64 `json:"truncatedLines"`
}

// Report is what a client sends.
type Report struct {
	Schema       int             `json:"schema"`
	Kind         string          `json:"kind"`
	Source       string          `json:"source,omitempty"`
	Description  string          `json:"description"`
	Email        string          `json:"email,omitempty"`
	App          App             `json:"app"`
	Features     json.RawMessage `json:"features,omitempty"`
	Crash        *Crash          `json:"crash,omitempty"`
	RecentErrors []string        `json:"recentErrors,omitempty"`
	Logs         *Logs           `json:"logs,omitempty"`
	Redaction    *Redaction      `json:"redaction,omitempty"`
}

// Stored is a report as kept: what the client sent and what the receiver adds.
type Stored struct {
	ID         string    `json:"id"`
	ReceivedAt time.Time `json:"receivedAt"`
	Report
}

// ValidationError says what is wrong with a report, for the client.
type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }

func invalid(format string, args ...any) error {
	return &ValidationError{Message: fmt.Sprintf(format, args...)}
}

func checkText(field, value string, max int) error {
	if !utf8.ValidString(value) {
		return invalid("%s is not valid UTF-8", field)
	}
	if len(value) > max {
		return invalid("%s is longer than %d bytes", field, max)
	}
	return nil
}

func checkLines(field string, lines []string, maxLines, maxLine int) error {
	if len(lines) > maxLines {
		return invalid("%s has more than %d entries", field, maxLines)
	}
	for _, line := range lines {
		if err := checkText(field, line, maxLine); err != nil {
			return err
		}
	}
	return nil
}

// Parse decodes and checks a report.
func Parse(body []byte) (*Report, error) {
	var r Report
	decoder := json.NewDecoder(bytes.NewReader(body))
	if err := decoder.Decode(&r); err != nil {
		return nil, invalid("the body is not a report: %v", err)
	}
	if decoder.More() {
		return nil, invalid("the body holds more than one value")
	}
	if r.Schema != Schema {
		return nil, invalid("schema %d is not supported", r.Schema)
	}
	if r.Kind != "bug" && r.Kind != "crash" {
		return nil, invalid(`kind must be "bug" or "crash"`)
	}
	if r.Source != "" && r.Source != "app" && r.Source != "web" {
		return nil, invalid(`source must be "app" or "web"`)
	}
	r.Description = strings.TrimSpace(r.Description)
	r.Email = strings.TrimSpace(r.Email)
	if r.Kind == "bug" && r.Description == "" {
		return nil, invalid("a bug report needs a description")
	}
	if r.Kind == "crash" && r.Crash == nil {
		return nil, invalid("a crash report needs its crash")
	}
	if r.Email != "" && (!strings.Contains(r.Email, "@") || strings.ContainsAny(r.Email, " \t\r\n<>")) {
		return nil, invalid("email is not an address")
	}
	checks := []error{
		checkText("description", r.Description, MaxDescription),
		checkText("email", r.Email, MaxEmail),
		checkText("app.version", r.App.Version, MaxShort),
		checkText("app.electron", r.App.Electron, MaxShort),
		checkText("app.chrome", r.App.Chrome, MaxShort),
		checkText("app.node", r.App.Node, MaxShort),
		checkText("app.os", r.App.OS, MaxShort),
		checkText("app.osRelease", r.App.OSRelease, MaxShort),
		checkText("app.arch", r.App.Arch, MaxShort),
		checkLines("recentErrors", r.RecentErrors, MaxRecentErrors, MaxRecentError),
	}
	if r.Crash != nil {
		checks = append(checks,
			checkText("crash.process", r.Crash.Process, MaxShort),
			checkText("crash.reason", r.Crash.Reason, MaxShort),
			checkText("crash.at", r.Crash.At, MaxShort),
		)
	}
	if r.Logs != nil {
		checks = append(checks,
			checkLines("logs.main", r.Logs.Main, MaxLogLines, MaxLogLine),
			checkLines("logs.frame", r.Logs.Frame, MaxLogLines, MaxLogLine),
		)
	}
	for _, err := range checks {
		if err != nil {
			return nil, err
		}
	}
	if len(r.Features) > 0 {
		if len(r.Features) > MaxFeatures {
			return nil, invalid("features is larger than %d bytes", MaxFeatures)
		}
		var features map[string]any
		if err := json.Unmarshal(r.Features, &features); err != nil || features == nil {
			return nil, invalid("features must be an object")
		}
		compact := new(bytes.Buffer)
		if err := json.Compact(compact, r.Features); err != nil {
			return nil, invalid("features must be an object")
		}
		r.Features = compact.Bytes()
	}
	return &r, nil
}

// Summary is the first line of the description, cut short, for lists.
func (r *Report) Summary() string {
	line, _, _ := strings.Cut(r.Description, "\n")
	if line == "" && r.Crash != nil {
		line = fmt.Sprintf("%s crash (%s)", r.Crash.Process, r.Crash.Reason)
	}
	if utf8.RuneCountInString(line) > 120 {
		runes := []rune(line)
		line = string(runes[:120]) + "…"
	}
	return line
}
