# Capability coverage

The [source review](README.md) covers 7 actions. Existing IDs carry forward. New means newly documented in this catalogue.

| Story                                            | Action                                | Access                                                                         | Status   | Catalogue |
| ------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------ | -------- | --------- |
| [US-UPLOAD-01](US-UPLOAD-01-identify-content.md) | Identify an allowed file format       | Host code with the bytes and an ordered format list                            | Current  | Existing  |
| [US-UPLOAD-02](US-UPLOAD-02-receive-file.md)     | Read one bounded multipart file       | Host-authorized request with an unread body                                    | Current  | Existing  |
| [US-UPLOAD-03](US-UPLOAD-03-confirm-upload.md)   | Consume a staged upload once          | Authorized owner with the preview digest and matching scope, actor and purpose | Current  | Existing  |
| [US-UPLOAD-04](US-UPLOAD-04-prepare-intake.md)   | Prepare private upload intake         | Host boot configuration and a writable private directory                       | Operator | New       |
| [US-UPLOAD-05](US-UPLOAD-05-install-staging.md)  | Publish the Lucid staging migration   | Host with Lucid, migration access and a writable application root              | Operator | New       |
| [US-UPLOAD-06](US-UPLOAD-06-preview-upload.md)   | Stage a file for preview              | Authorized request and configured staging disk and store                       | Current  | New       |
| [US-UPLOAD-07](US-UPLOAD-07-prune-uploads.md)    | Reclaim expired and abandoned uploads | Worker sharing the staging disk and store                                      | Operator | New       |
