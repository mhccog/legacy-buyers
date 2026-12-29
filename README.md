# Legacy Buyers

The buyer side of legacy-business matchmaking: finding, qualifying and following up buyers who would take over long-established heritage and craft businesses and keep their name, craft and staff.

- **Workspace (private):** https://mhccog.github.io/legacy-buyers/
- **Buyer sign-up page (public, not indexed):** https://mhccog.github.io/legacy-buyers/signup/
- **Seller side:** the [Wealth Trade Map](https://mhccog.github.io/wealth-trade-map/) and its Buyers tab.

## Workspace

Unlocked with the same passphrase as the Wealth Trade Map. It uses the same private buyer storage, so a buyer added or edited on either site shows up on the other.

- **Today:** one next step, who to contact or follow up with today, what is coming up this week, and a calm count of where buyers stand.
- **Pipeline:** buyers grouped by stage: Prospect, Contacted, Talking, Qualified, Active. Tap a stage on a buyer's profile to move them.
- **Buyer profile:** qualification checklist (trade they want, budget, would run it, keeps the name and staff, funds checked), follow-up date and note, details, matching businesses from the map, introductions, and history. Delete asks for confirmation.
- **Matching businesses:** read-only from the map, using the same trade and location rules as the map's Buyers tab. A match does not mean a business is for sale; a business is only shown as "Open to selling" if it was marked so on the map.
- **Prospects:** `prospects.json`, 22 organisations that buy established UK businesses (heritage and craft buyers, long-term and stewardship owners, search funds and succession buyers), with what they look for, a fact about their record, public contact route and sources. **Add to pipeline** adds one as a prospect.
- **Sign-ups:** submissions from the sign-up page. **Approve** moves one into the pipeline as a prospect. **Decline** deletes it after confirmation.
- **Listen:** small listen buttons read a section aloud with the device's voices; the player has a voice picker and speed.
- Offline copy on the device: `localStorage` key `lb:buyers`, removed when the workspace is locked.

## Sign-up page

Asks for name, email, optional phone, background, trades, budget range, locations, funding (own money, investors, loan, mix), whether they would run it, and plans for the name and staff, plus a required consent box. No file uploads. It asks people not to send bank details, proof of funds or financial documents. It has `noindex`.

## Storage

Base URL: `https://wealth-trade-map-sync.carplay.workers.dev` (Worker `wealth-trade-map-sync`, source in the wealth-trade-map repo under `worker/`). Only `https://mhccog.github.io` is an allowed browser origin.

- `GET /buyers`, `PUT /buyers { baseRev, data }`: the shared buyer document, passphrase in `X-App-Key`. `409` if `baseRev` is old.
- Optional buyer fields used here: `status`, `followUp`, `followNote`, `email`, `phone`, `background`, `role`, `funding`, `tradesText`, `budgetText`, `plans`, `prospectId`, `website`, `intakeId`, `log`.
- `POST /intake`: public, write-only sign-up. Honeypot `website_confirm`, size caps, 3 per visitor per day, 40 per day, 60 waiting.
- `GET /intake`, `POST /intake/approve {id}`, `POST /intake/decline {id}`: passphrase only.
- `GET /data`: the map document, read here only to list businesses.

## Files

- `index.html`, `app.js`, `style.css`: the workspace.
- `signup/index.html`, `signup/signup.js`: the sign-up page.
- `prospects.json`: public prospect research.

Hosted free on GitHub Pages from `main`. No secrets are in this repo.
