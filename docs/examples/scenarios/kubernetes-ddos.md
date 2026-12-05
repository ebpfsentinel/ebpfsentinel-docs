# Kubernetes DDoS Protection

Protect a Kubernetes cluster with DDoS mitigation, rate limiting, and container-aware alerting via DaemonSet deployment.

## Scenario

- Kubernetes cluster with Cilium CNI (netkit devices)
- Public-facing services on ports 80, 443
- Need SYN flood protection + per-IP rate limiting
- Container-aware alerts (pod name, namespace, labels)

## DaemonSet Deployment

Install the signed chart from the release, which renders the DaemonSet with the
warden beside the agent, the host `/proc` mounted read-only at `/host/proc`, and
the agent's own capabilities dropped (see
[Kubernetes Deployment](../../operations/deployment/kubernetes.md)). The
configuration below goes in as the chart's `configOverride`:

```bash
helm install ebpfsentinel oci://ghcr.io/ebpfsentinel/charts/ebpfsentinel \
  --version <version> -n ebpfsentinel --create-namespace \
  --set-file configOverride=ebpfsentinel.yaml
```

The chart pulls the signed `ghcr.io/ebpfsentinel/ebpfsentinel` image at the
release's version. Keep the ports and `bpf_token.bpffs_path` as the chart sets
them ([Full configuration](../../operations/deployment/kubernetes.md#full-configuration)).

## Agent Configuration

`ebpfsentinel.yaml`:

```yaml
agent:
  interfaces: [eth0]
  attach_mode: auto            # netkit for Cilium pods, TC for host interfaces
  bind_address: 0.0.0.0
  allow_plaintext_api: true
  http_port: 8080
  grpc_port: 50051
  metrics_port: 9090
  bpf_token:
    bpffs_path: /sys/fs/bpf/ebpfsentinel

conntrack:
  enabled: true

container:
  resolver:
    enabled: true
    proc_path: /host/proc
  kubernetes:
    enabled: true

firewall:
  default_policy: drop
  rules:
    - id: allow-web
      priority: 10
      action: allow
      protocol: tcp
      dst_port: "80-443"
    - id: allow-dns
      priority: 20
      action: allow
      protocol: udp
      dst_port: 53
    - id: allow-kubelet
      priority: 30
      action: allow
      protocol: tcp
      src_ip: "10.0.0.0/8"
      dst_port: "10250-10252"

ratelimit:
  enabled: true
  # Each source address gets its own bucket at these values.
  default_rate: 5000
  default_burst: 10000
  default_algorithm: token_bucket

ddos:
  enabled: true
  syn_protection:
    enabled: true
    threshold_mode: true
    threshold_pps: 1000
  icmp_protection:
    enabled: true
    max_pps: 100
    max_payload_size: 1024
  amplification_protection:
    enabled: true
    ports:
      - { port: 53, protocol: udp, max_pps: 1000 }
      - { port: 123, protocol: udp, max_pps: 500 }
      - { port: 1900, protocol: udp, max_pps: 500 }
      - { port: 11211, protocol: udp, max_pps: 100 }

alerting:
  routes:
    - name: k8s-critical
      destination: webhook
      min_severity: high
      webhook_url: "https://hooks.example.com/k8s-soc"
```

## Verification

```bash
# Check the agent is running (pod links attach as they appear)
ebpfsentinel-agent status

# Verify DDoS protection
ebpfsentinel-agent ddos status
ebpfsentinel-agent ddos attacks

# Watch live connections with pod enrichment
ebpfsentinel-agent conntrack watch

# Monitor rate limiting
ebpfsentinel-agent ratelimit list

# Check alerts include pod context
ebpfsentinel-agent alerts list --component ddos -o json | jq '.[] | {severity, pod_name, namespace}'

# Metrics for Grafana
curl http://localhost:9090/metrics | grep -E "ddos|ratelimit"
```
