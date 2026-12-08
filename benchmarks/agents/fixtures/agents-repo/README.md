# pipeline-fixture

A small synthetic TypeScript repository used as the task fixture for the Stage B pilot.

The pipeline dispatches named stages, plans their cost, retries failures with a backoff, and
rotates session tokens. Some behaviour is deliberately wrong; the pilot tasks ask an agent to
find, change or describe it.

Run the suite with:

```bash
node --test 'tests/**/*.test.ts'
```
