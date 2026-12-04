{{- define "freelens-server.name" -}}
{{- default .Chart.Name .Values.nameOverride | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "freelens-server.fullname" -}}
{{- if .Values.fullnameOverride }}
{{- .Values.fullnameOverride | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- $name := default .Chart.Name .Values.nameOverride }}
{{- if contains $name .Release.Name }}
{{- .Release.Name | trunc 63 | trimSuffix "-" }}
{{- else }}
{{- printf "%s-%s" .Release.Name $name | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}
{{- end }}

{{- define "freelens-server.labels" -}}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
app.kubernetes.io/name: {{ include "freelens-server.name" . }}
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
app.kubernetes.io/part-of: freelens
{{- end }}

{{/* Selector labels of a component: pass (list $ "gateway"). */}}
{{- define "freelens-server.selectorLabels" -}}
{{- $root := index . 0 -}}
app.kubernetes.io/name: {{ include "freelens-server.name" $root }}
app.kubernetes.io/instance: {{ $root.Release.Name }}
app.kubernetes.io/component: {{ index . 1 }}
{{- end }}

{{- define "freelens-server.gateway.fullname" -}}
{{- printf "%s-gateway" (include "freelens-server.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "freelens-server.recorder.fullname" -}}
{{- printf "%s-recorder" (include "freelens-server.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}

{{- define "freelens-server.image" -}}
{{- if .Values.image.digest }}
{{- printf "%s@%s" .Values.image.repository .Values.image.digest }}
{{- else }}
{{- printf "%s:%s" .Values.image.repository (default .Chart.AppVersion .Values.image.tag) }}
{{- end }}
{{- end }}

{{- define "freelens-server.tlsSecretName" -}}
{{- if .Values.tls.secretName }}
{{- .Values.tls.secretName }}
{{- else }}
{{- printf "%s-tls" (include "freelens-server.fullname" .) | trunc 63 | trimSuffix "-" }}
{{- end }}
{{- end }}

{{/* Whether the chart generates the certificate itself. */}}
{{- define "freelens-server.tlsGenerated" -}}
{{- if and (not .Values.tls.secretName) (not .Values.tls.certManager.enabled) }}true{{ end }}
{{- end }}

{{/* The host of discovery.url, without its port or IPv6 brackets. */}}
{{- define "freelens-server.discoveryHost" -}}
{{- if .Values.discovery.url }}
{{- $host := (urlParse .Values.discovery.url).host }}
{{- $host = regexReplaceAll ":[0-9]+$" $host "" }}
{{- trimSuffix "]" (trimPrefix "[" $host) }}
{{- end }}
{{- end }}

{{/* The DNS names of the gateway's certificate, as a YAML list. */}}
{{- define "freelens-server.tlsDnsNames" -}}
{{- $svc := include "freelens-server.gateway.fullname" . }}
{{- $ns := .Release.Namespace }}
{{- $names := list $svc (printf "%s.%s" $svc $ns) (printf "%s.%s.svc" $svc $ns) (printf "%s.%s.svc.cluster.local" $svc $ns) }}
{{- $host := include "freelens-server.discoveryHost" . }}
{{- if and $host (not (regexMatch "^[0-9.]+$|:" $host)) }}
{{- $names = append $names $host }}
{{- end }}
{{- if and .Values.gateway.ingress.enabled .Values.gateway.ingress.host }}
{{- $names = append $names .Values.gateway.ingress.host }}
{{- end }}
{{- toYaml (concat $names .Values.tls.extraDnsNames | uniq) }}
{{- end }}

{{/* The IP addresses of the gateway's certificate, as a YAML list. */}}
{{- define "freelens-server.tlsIpAddresses" -}}
{{- $ips := list }}
{{- $host := include "freelens-server.discoveryHost" . }}
{{- if and $host (regexMatch "^[0-9.]+$|:" $host) }}
{{- $ips = append $ips $host }}
{{- end }}
{{- if .Values.gateway.service.loadBalancerIP }}
{{- $ips = append $ips .Values.gateway.service.loadBalancerIP }}
{{- end }}
{{- toYaml (concat $ips .Values.tls.extraIpAddresses | uniq) }}
{{- end }}

{{/*
The generated CA and certificate, made once per render and kept in the root context, so that the
Secret, the marker and the gateway's checksum all see the same ones. An existing Secret is reused: its
CA always, its certificate while it was made for the same names.
*/}}
{{- define "freelens-server.generatedTLS" -}}
{{- if not (hasKey . "freelensServerTLS") }}
{{- $dns := include "freelens-server.tlsDnsNames" . | fromYamlArray }}
{{- $ips := include "freelens-server.tlsIpAddresses" . | fromYamlArray }}
{{- $sans := sha256sum (toJson (list $dns $ips)) }}
{{- $days := int .Values.tls.validityDays }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace (include "freelens-server.tlsSecretName" .) }}
{{- $data := dict }}
{{- if and $existing $existing.data (hasKey $existing.data "ca.crt") (hasKey $existing.data "ca.key") }}
{{- $ca := buildCustomCert (index $existing.data "ca.crt") (index $existing.data "ca.key") }}
{{- if and (eq (index ($existing.metadata.annotations | default dict) "freelens.app/sans" | default "") $sans) (hasKey $existing.data "tls.crt") }}
{{- $data = dict "ca.crt" (index $existing.data "ca.crt" | b64dec) "ca.key" (index $existing.data "ca.key" | b64dec) "tls.crt" (index $existing.data "tls.crt" | b64dec) "tls.key" (index $existing.data "tls.key" | b64dec) }}
{{- else }}
{{- $cert := genSignedCert (include "freelens-server.gateway.fullname" .) $ips $dns $days $ca }}
{{- $data = dict "ca.crt" $ca.Cert "ca.key" $ca.Key "tls.crt" $cert.Cert "tls.key" $cert.Key }}
{{- end }}
{{- else }}
{{- $ca := genCA (printf "%s CA" (include "freelens-server.fullname" .)) $days }}
{{- $cert := genSignedCert (include "freelens-server.gateway.fullname" .) $ips $dns $days $ca }}
{{- $data = dict "ca.crt" $ca.Cert "ca.key" $ca.Key "tls.crt" $cert.Cert "tls.key" $cert.Key }}
{{- end }}
{{- $_ := set $data "sans" $sans }}
{{- $_ := set . "freelensServerTLS" $data }}
{{- end }}
{{- toJson (get . "freelensServerTLS") }}
{{- end }}

{{/* The CA the marker publishes, or nothing. */}}
{{- define "freelens-server.caBundle" -}}
{{- if .Values.discovery.caBundle }}
{{- .Values.discovery.caBundle }}
{{- else if include "freelens-server.tlsGenerated" . }}
{{- index (include "freelens-server.generatedTLS" . | fromJson) "ca.crt" }}
{{- else if .Values.tls.secretName }}
{{- $existing := lookup "v1" "Secret" .Release.Namespace .Values.tls.secretName }}
{{- if and $existing $existing.data (hasKey $existing.data "ca.crt") }}
{{- index $existing.data "ca.crt" | b64dec }}
{{- end }}
{{- end }}
{{- end }}

{{- define "freelens-server.features" -}}
{{- $features := list }}
{{- if .Values.gateway.rows.enabled }}{{ $features = append $features "rows" }}{{ end }}
{{- if .Values.recorder.enabled }}{{ $features = append $features "timeline" }}{{ end }}
{{- if .Values.gateway.clientCertificates.enabled }}{{ $features = append $features "client-certificates" }}{{ end }}
{{- join "," $features }}
{{- end }}

{{- define "freelens-server.podSecurityContext" -}}
runAsNonRoot: true
runAsUser: 65532
runAsGroup: 65532
fsGroup: 65532
seccompProfile:
  type: RuntimeDefault
{{- end }}

{{- define "freelens-server.containerSecurityContext" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
runAsNonRoot: true
capabilities:
  drop: [ALL]
{{- end }}
