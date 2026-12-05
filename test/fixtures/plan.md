# Plan 001 — Statistics

When this plan is done, the fixture can report how many values a list has and their mean.

## Increments

### 1. Count

**Goal:** The fixture can count a list of values.

**Done when:**

- `stats.mjs` exports `count(values)`, which returns the number of values.
- `count([])` returns 0 and `count([4, 5, 6])` returns 3.
- `node --test` covers both cases.

**Out of scope:** Changes to `totals.mjs`.

### 2. Mean

**Goal:** The fixture can average a list of values.

**Done when:**

- `stats.mjs` exports `mean(values)`, which returns `total(values) / count(values)`, using `total` from `totals.mjs`.
- `mean([2, 4])` returns 3.
- `node --test` covers it.

**Out of scope:** Handling an empty list. Changes to `totals.mjs`.
