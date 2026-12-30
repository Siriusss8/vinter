# Vinter

A small open-source browser extension (Chrome and Firefox, Manifest V3) that adds a **Seller** filter to Vinted's search page, styled like the native filter chips.

| Filter | Source |
| --- | --- |
| Seller country (pick one or more) | `country_iso_code` from `/api/v2/users/{id}` |
| Minimum reviews (0 = "no reviews" filter) | `feedback_count` |
| Minimum rating | `feedback_reputation` (0–1, shown as 0–5 stars) |
| Minimum account age | estimated from the user ID (see below) |
| Last seen | `last_loged_on_ts` |
| Recent reviews | average of the 10 latest non-automatic reviews (`/api/v2/user_feedbacks`) |
| Reused photos (experimental) | perceptual hash of cover photos, matched across different sellers |

Filtered listings can be **hidden** or **dimmed**. Dimmed cards get a label with the reason, e.g. "0 reviews · New account (~4 months)". The UI follows the page language (it, fr, de, es, en) and settings sync across tabs.

## Install (development)

```sh
npm install
npm run start:chrome    # or: npm run start:firefox
npm test                # unit tests for src/lib; CI runs these and lint
npm run lint
npm run build           # zip in dist/
```

You can also load it by hand. In Chrome, open `chrome://extensions`, enable Developer mode, click "Load unpacked" and pick `vinter/`. In Firefox, open `about:debugging` → This Firefox → "Load Temporary Add-on" and pick `vinter/manifest.json`.

## How it works

- `src/hook.js` runs in the page's world. It passes along the catalog API responses Vinted already fetches, so the extension learns which seller owns each listing. As a fallback it reads the same data from React's props on the cards. It also signals when React hydration is done. Changing the DOM before that point makes Vinted's React app throw error #418.
- `src/content.js` adds the chip and panel by cloning a native filter chip. It looks up each seller once and caches the result.
  - Every seller on the current page is checked, so listings don't vanish while you scroll. Cards within about one screen of the viewport go first.
  - When the page is done, it fetches the next results page (the pagination link's HTML, one request) and looks up its sellers ahead of time. In testing, about 80% of page 2's sellers were already known when it opened. The rest differ because Vinted reshuffles results slightly.
  - Lookups that nothing needs any more (filters changed, user paginated away) are dropped. Lookups that keep failing are skipped for 10 minutes so they can't stall the rest. Errors that a retry can't fix, such as an expired session, are not retried.
  - Listings whose seller could not be checked stay visible, and the panel shows how many there are. If that number stays high, Vinted has probably changed its API or page structure.
  - A cached seller counts as up to date for 24 hours and is kept for 30 days. After the first day the old verdict is still used right away. It is refreshed when nothing else is waiting, or not at all if a new lookup can't change it (a seller who had enough reviews last week still does, and countries hardly ever change). "Last seen" is the exception: an old profile can't show that a seller is inactive, so those are looked up again first.
  - If account age is the only seller filter, sellers whose ID already proves they are old enough are not looked up.
  - Each seller has its own storage key. Lookups are saved every few seconds and picked up by the other open tabs.
  - Hidden tabs pause and give their turn to visible tabs.
  - "Recent reviews" asks for only written reviews (`by=user`, 10 per request). It is skipped for sellers with 10 reviews or fewer, where the lifetime rating is used instead, and only fetched again when the seller's review count changes.
- `src/background.js` runs one shared limiter (`lib/limiter.js`) for all Vinted tabs, so more tabs don't mean more traffic. Tabs ask it for a slot before each API call and report the outcome. The first 20 on-screen lookups in a minute go out as a burst, 250 ms apart, and later ones at 1 per second. Off-screen and next-page work runs at half that rate. All of it together stays at or below 28 requests in any minute, because in live tests Vinted refused the 31st request within a minute. There is no burst while recovering from a 429. On a 429 it doubles the interval and pauses, using `Retry-After` when Vinted sends it (in testing it was 60 s). A Cloudflare challenge pauses it for at least 2 minutes. Other errors pause it for 5 seconds, doubling up to a minute until something succeeds. The requests themselves are still made from the tab so they carry the site's cookies. The background script also hashes listing photos: Vinted's image CDN sends no CORS headers, so only the extension context can read pixels.
- `src/lib/` contains pure modules (extract, filters, age, cache, dhash, queue, limiter, i18n) with no browser dependencies.

### Account age

Vinted does not expose a creation date. User IDs are allocated in increasing order, so `lib/age.js` maps the ID to a date by interpolating between sampled anchors. Anchors are dated by the earliest proof that the account existed. Every looked-up profile also tightens the estimate. Estimates are upper bounds, so they err toward "younger". In December 2025 new IDs jumped from about 317 million to about 3.12 billion, and the table has anchors on both sides. Expect the estimate to be off by a few weeks, and refresh the table if Vinted changes how it allocates IDs.

## Limitations

- Account age is an estimate.
- Vinted's search has no country option and its results don't say where a seller is, so the country filter checks sellers one by one like the other filters. Listings stay visible until their seller is checked. It uses the country on the seller's profile, which says nothing about the actual shipping price.
- The first time a seller is seen it usually costs one request (two with "Recent reviews" for sellers with more than 10 reviews). The first 20 sellers on screen are decided within about 5 seconds. A whole fresh page of about 95 sellers takes around 3.5 minutes, and the next page about as long again in the background. Scrolling quickly through new listings can use up the minute's 28 requests, and then the rest wait. Repeat sellers come from the cache.
- Preparing the next page downloads its HTML once (about 3.5 MB).
- Reused-photo detection only compares listings you have loaded in this tab. Treat matches as a hint: popular items share stock photos.
- The extension relies on Vinted's `data-testid` attributes and internal API, both of which can change without notice.

## Ideas for other signals

These were checked against the live API and look feasible:

- **Review trend:** compare the recent average with the lifetime one, e.g. a 4.9 lifetime rating whose last 10 reviews average 3.0. The data is already fetched for the "Recent reviews" filter.
- **Dormant account reactivated:** the oldest review is years old, nothing happened in between, and suddenly there are many new listings. Needs one more review page per seller.
- **Verification:** `verification.google/facebook` with their `verified_at` dates.
- **Bulk sellers:** a high `item_count` on a very young account.
- **Duplicate descriptions:** shingle and MinHash titles/descriptions across sellers, the same way photos are handled. Descriptions are only on item pages, so this costs a request per listing.

## Privacy

There are no analytics and no external servers. The extension only calls the Vinted site you are browsing, from your browser. Settings and the seller cache stay in `chrome.storage.local`.

## License

MIT
