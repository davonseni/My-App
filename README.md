# My Day Sync

A separate, local-first sync preview for the My Day planner. The original app is unchanged. The preview retains the planner, contacts and photos, projects, archive, partner snapshots, backup transfer and desktop file-link features from the local My Day copy.

## Run locally

Requires Node.js 18+ and Python 3. From this repository run

    node --test test/*.test.mjs
    python3 -m http.server 8765 --bind 127.0.0.1

Open http://127.0.0.1:8765/preview/ . Use the preview's backup import to bring a My Day backup across. The preview uses separate browser storage. Export a backup before moving any real data.

## Sync behavior

Each user has one planner and up to two registered device IDs. The first device creates the row; the second joins through a revision-checked update. A third device is refused. An existing device can release its slot with **Unlink this device**. Local data remains available. Device IDs are per browser installation, so clearing browser storage can require releasing an old slot.

The app checks on connection, local edits, focus, network return and every ten seconds while open. Browsers may suspend background tabs. Independent changes merge against the last shared snapshot. Competing edits, divergent week changes and daily capacity overflow require an explicit choice. Conflict choices are checked against the remote revision. Offline edits remain local and retry on reconnection. Whole-copy conflict resolution can discard the other version, so export a backup first.

## Service integration

The adapter targets `https://adgvqfterdufjypnwjxq.supabase.co`. The development schema is in `database/schema.sql`. It has not been applied. No production deployment or live data writes are performed by this repository's tests.

The preview does not implement sign-in. An embedding application must supply its existing authenticated user ID and a function returning the service request headers for that session. After the preview module loads, call

    await window.MyDaySync.connect({
      userId: existingUserId,
      headers: () => existingSessionHeaders()
    });

Call `window.MyDaySync.disconnect()` on sign-out and reconnect after a session change. The header provider is called for each request and is not persisted. Each user has a separate local planner. The first connection asks whether to associate the unassigned preview planner with that user. The host must reconnect after a page reload.

Before any production rollout, the service owner must review and provide the authenticated service integration and appropriate access controls for the table, then apply the schema in an approved environment. The supplied schema alone does not establish user access isolation. No live Supabase session or permission to apply schema changes was available to this implementation. Test the real service with two test devices before requesting deployment approval.

## Tests

The Node tests cover merge behavior, two-way changes, concurrent enrollment, conflict resolution, stale choices, offline retry, interrupted requests, invalid data and the REST adapter using a simulated service. A local Chromium smoke check verifies that the preview and sync module load. Tests do not exercise the live Supabase project.
