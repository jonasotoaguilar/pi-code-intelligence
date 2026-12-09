# FAQ: pooling questions we hear often

## Is connection pooling enabled by default?

Connection pooling is described on the project front page and in the design notes. This entry
repeats the summary so a reader searching the FAQ finds the topic.

## Does connection pooling change the upstream protocol?

No. Pooling is a transport detail. The upstream sees the same requests it would see without it.

## Where is connection pooling configured?

Pooling is configured with the rest of the gateway configuration. This FAQ entry does not name the
property, because the property belongs to the configuration reference rather than to the FAQ.
