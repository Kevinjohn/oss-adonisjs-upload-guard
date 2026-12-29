# User story catalogue

Reviewed source: `main` (package v0.1.3).

## Index

| Story        | Action                                                                    | Spec                                                    |
| ------------ | ------------------------------------------------------------------------- | ------------------------------------------------------- |
| US-UPLOAD-01 | Verify binary magic bytes, full-stream UTF-8/NUL and JSON syntax          | [content_sniff.spec.ts](../tests/content_sniff.spec.ts) |
| US-UPLOAD-02 | Stream bounded single-file multipart uploads with Slowloris protection    | [upload_guard.spec.ts](../tests/upload_guard.spec.ts)   |
| US-UPLOAD-03 | Stage and atomically consume digest- and purpose-bound uploads with Lucid | [staging.spec.ts](../tests/staging.spec.ts)             |
