# Building a reliable service

Use the **request budget** to choose a timeout. Log _which dependency_ timed out and keep the trace ID in `request_id`. The [HTTP semantics reference](https://www.rfc-editor.org/rfc/rfc9110.html?utm_source=preview#name-retry-after) explains the response header. citepreviewhttppreviewbackoff

> Retry only when the request is safe to repeat. If the server sends a retry time, honor it.

## Retry policy

1. Give each downstream call a deadline.
   - Record the elapsed time and outcome.
   - Add jitter to spread retries over time.
2. Return an actionable error once the budget runs out.

- [x] Preserve the trace ID.
- [ ] Measure retries during a load test.

| Outcome | Retry? | What to record | Example |
| :--- | :---: | :--- | :--- |
| Timeout | Yes | Elapsed time | `deadline_exceeded` |
| Rate limit | Depends | Retry delay | `retry_after_ms` |
| Invalid request | No | Validation field | `invalid_argument` |

```javascript
// Track the time left before the request deadline.
const remainingMs = Math.max(0, deadlineMs - performance.now());
const response = await fetch(endpoint, { signal: AbortSignal.timeout(remainingMs) });
```

## Backoff

For retry \(n\), use the smaller of the configured cap and the exponential delay.
\[
D_n = \min\left(D_{\mathrm{cap}}, D_0 * 2^{n}\right)
\]

A request could cost $5 and $10 on two different plans. Keep billing units visible.

---

The name entity["organization","Internet Engineering Task Force"] is part of the text. An unknown citation disappears. filecitepreviewmissing
