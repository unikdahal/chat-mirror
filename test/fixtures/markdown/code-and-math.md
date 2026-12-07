# Code and equations

### Python

```python
def ratio(sent: int, received: int) -> float:
    """Return the fraction of accepted records."""
    return received / sent if sent else 0.0
```

### Rust

```rust
fn last_sample(samples: &[u32]) -> Option<u32> {
    samples.last().copied()
}
```

### SQL

```sql
SELECT status, COUNT(*) AS request_count
FROM request_log
WHERE elapsed_ms >= 100
GROUP BY status;
```

### Bash

```bash
printf '%s\n' "$PATH" | tr ':' '\n'
```

### JSON

```json
{
  "budgetMs": 1200,
  "maxRetries": 3,
  "override": null
}
```

### HTML

```html
<details open>
  <summary>Current policy</summary>
  <p>Retry when the request can be repeated safely.</p>
</details>
```

### Auto-detected fence

```
{"samples": [10, 15, 20], "complete": true}
```

The mean of the observed values is

$$
\overline{x} = \frac{1}{n}\sum_{i=1}^{n} x_i
$$

and the centered value is \(x_i - \overline{x}\). The Markdown delimiters inside the equations should remain literal TeX.
