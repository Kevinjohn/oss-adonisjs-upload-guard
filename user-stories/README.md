# User story catalogue

Intake, preview, confirmation and maintenance for a single multipart file.

Reviewed [source `3fdffd7efd40093e6dc6074fe9c18a41a7e0a3ee`](https://github.com/Kevinjohn/oss-adonisjs-upload-guard/tree/3fdffd7efd40093e6dc6074fe9c18a41a7e0a3ee). The manifest is at `0.1.3`. This source includes [unreleased changes](../CHANGELOG.md#unreleased) since that version. All 3 existing IDs are retained.

| Story                                            | Action                                | Status   |
| ------------------------------------------------ | ------------------------------------- | -------- |
| [US-UPLOAD-01](US-UPLOAD-01-identify-content.md) | Identify an allowed file format       | Current  |
| [US-UPLOAD-02](US-UPLOAD-02-receive-file.md)     | Read one bounded multipart file       | Current  |
| [US-UPLOAD-03](US-UPLOAD-03-confirm-upload.md)   | Consume a staged upload once          | Current  |
| [US-UPLOAD-04](US-UPLOAD-04-prepare-intake.md)   | Prepare private upload intake         | Operator |
| [US-UPLOAD-05](US-UPLOAD-05-install-staging.md)  | Publish the Lucid staging migration   | Operator |
| [US-UPLOAD-06](US-UPLOAD-06-preview-upload.md)   | Stage a file for preview              | Current  |
| [US-UPLOAD-07](US-UPLOAD-07-prune-uploads.md)    | Reclaim expired and abandoned uploads | Operator |

See [coverage](COVERAGE.md), [roles and shared rules](REFERENCE.md), [decision gaps](GAPS.md) and the [story template](TEMPLATE.md).
