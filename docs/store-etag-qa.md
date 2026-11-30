# Blob conditional-write correction

Live testing with a separate, synthetic 6,027-byte object reproduced a provider mismatch: compressed GET returned a weak `W/` ETag while Blob conditional PUT required the strong ETag. This prevented updates even though the JSON was valid. The production event object was not used for this test.

`blobAdapter.read` now requests `Accept-Encoding: identity`. The live probe confirmed the returned ETag exactly matched PUT and HEAD, the downloaded JSON remained byte-for-byte identical, and conditional overwrite succeeded. No weak validator is blindly converted to a strong one. The temporary object was deleted in `finally`.

After the change, all 157 tests in 8 files and the production build passed. Fresh API/lib coverage: 100% lines/functions, 99.77% statements, 98.13% branches. Evidence remains locally in `.local/identity-etag-evidence.json` and `.essential-qa/runs/entry-codes-final.xml`.

The 50-attendee shared-IP test uses 150 sequential authentication requests and verifies rate-limit behavior. A complete 50-way provider load test was not repeated after this correction; no concurrent-load pass is claimed. Browser rendering remains unverified because the browser tool was unavailable. Production HTTP checks independently confirmed one initial button, no initial links, the original KCC mark, and an authorized organizer code inventory response.
