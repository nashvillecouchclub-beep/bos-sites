Review QR pages (Booked Out engine item 6, Dec 22 2026).
Each paying client's printed QR card / decal opens https://getbookedoutsolutions.com/rv/<slug>.
The engine (booked_out/reviewasks.py rv_page) writes rv/<slug>/index.html: a static page that forwards EVERY scan to
that client's one Google review link (no question, no stars, no happy/unhappy fork, nothing about the customer).
/r/ is the free reports (bookedout-freereport worker) - never put review pages there.
/rv/ is NOT in _routes.json, so the _worker.js front door never runs for it: Pages serves the file as-is.
