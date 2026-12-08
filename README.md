# Seat Hold Lifecycle

Replay an exported seat-reservation log offline to explain expired checkout holds, overlapping reservations, retries, and out-of-order delivery. It produces a final seat inventory and records why each event was accepted or rejected. It does not perform bookings or contact a ticketing system.

## Quick start

Requires Node.js 20 or newer, no dependencies.

```sh
node audit.mjs examples/matinee.json
npm test
```

The synthetic matinee log has a competing hold, a claim exactly at expiry, a retry, and a delivery-order inversion. The result books A04 for `guest-b`, makes A05 and B01 available again, and leaves B02 held as of second 85. The example intentionally exits 1.

## Input and rules

Supply a UTF-8 JSON object with `seats` (unique IDs), `asOf` (nonnegative integer seconds since an arbitrary shared origin), and `events` (one array, delivery order). Start with a complete log from an all-available inventory. IDs contain 1–64 ASCII letters, digits, underscores or hyphens and must begin with a letter or digit. Supply pseudonyms or synthetic IDs only.

Every event contains `id`, `at`, `seq`, `kind`, `seat` and `holder`:

| Kind | Additional field | Rule |
| --- | --- | --- |
| `hold` | `ttl` (positive integer seconds) | Reserve an available seat. Its event ID is the hold ID. |
| `claim` | `holdId` | Book the seat only while that exact hold is active for that seat and holder. |
| `release` | `holdId` | Release that exact active hold. Does not cancel a booking. |

Events replay by `(at, seq)`; at one tick, sequence determines action order across the log. The claim/release window excludes `at + ttl`, so expiration happens before processing an event at the boundary. Exact event-ID retries are ignored, regardless of JSON key order. Contradictory reuse of an event ID or a shared ordering key among different events rejects the input rather than inventing a timeline. The input cannot contain events after `asOf`. Limits: 25 MiB input, 100,000 seats and 100,000 supplied events; numeric values must be safe integers.

The JSON report includes source rows for event decisions and ingest anomalies. `reordered` counts inversions against the previous distinct event in input order, not all events displaced by sorting. Evidence starts with input-order anomalies, followed by replay decisions and inferred expirations as the relevant seat is evaluated; expiration timestamps are therefore not globally sequenced in the output array.

- **0**: replay completed, no rejected or out-of-order events (exact retries are fine).
- **1**: report produced with rejected or out-of-order events.
- **2**: invalid input or usage, no report.

This is a diagnostic model, not an event-store recovery tool. It does not infer missing history, reproduce per-vendor clock or hold renewal rules, or model waitlists, transfers, cancellations, payments, or groups of adjacent seats.

MIT licensed.
