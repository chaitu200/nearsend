# NearSend Direct · One-code beta

The sender opens the site and creates an 8-digit pairing code. The
recipient opens the same site on their device, enters the code, and
requests a connection. The sender approves the request, then either
participant can select up to 24 files. Only selected files are listed
to the peer. The recipient can save an individual file or save all selected files
in one ZIP. Batch downloads preserve the original file bytes. Keep both tabs open until it finishes.

The single-use code expires after five minutes. A successful handshake
deletes its signaling row when the connection opens; uncompleted or
abandoned rooms cannot be read after expiry and are cleaned up on new
room creation. D1 stores transient signaling and abuse counters, not
filenames or file bytes. ICE negotiation can expose connection address
information; do not post pairing codes publicly. A code never grants
access to a device's folders or unselected files.

WebRTC sends encrypted chunks directly where possible. Supported
Windows browsers stream to the chosen destination. Other supporting
browsers can stream to private storage on the receiving device, then
export to Files. The site has no per-file size cap; storage, browser
quotas, and network speed still apply. A wider in-flight data window
and chunks of up to 64 KiB help fill fast links without loading the
whole file into memory. Restricted networks may need a TURN relay you
configure on both devices. TURN forwards encrypted packets and does
not require a cloud file store for this app.

## Build and test

Use Node.js 24 and Python 3 for the archive verification test. Run
`node scripts/build.mjs`, then run `node --test *.test.mjs`.
The repository contains the browser and Worker source. GitHub Pages alone
cannot run the pairing API. For ChatGPT Sites deployment, set the target
project ID in `.openai/hosting.json` and bind the D1 database. The server bundle
embeds browser assets and uses a D1 binding for its narrow pairing API.
The SQL migrations are in drizzle/. Tests use SQLite and a simulated
RTC data channel; they do not benchmark real Wi-Fi or mobile data.

## Use a domain you own

Register an available domain using your own registrar account. Attach
it to the published Site as a custom domain and enter the DNS records
Sites supplies at your registrar. Keep the domain registered in your
name and make sure the custom-domain status becomes active before
handing out the new URL. OpenAI's Sites guide documents this workflow:
https://help.openai.com/en/articles/20001339-creating-and-using-chatgpt-sites

## Group mode

The home page supports one sender and up to five approved receivers sharing
one five-minute code. Select up to 24 files and send the same batch to every
connected device. Transfers run concurrently across devices and sequentially
per device; a multi-file selection arrives as one ZIP per receiver, who can accept or decline it once.
The sender's bandwidth is shared across connections. The old one-to-one
mode remains at /direct. The second SQL migration adds only signaling
tables for groups and peers; neither mode stores file bytes on the server.

## One-to-one: test different networks

In /direct, open Network options and enter a TURN provider's URL,
username and password or paste the returned temporary ICE server
credentials JSON. Do not paste an API key. The configuration stays in the
browser tab. Test relay on both devices before creating a fresh pairing
code. Optionally require a relay on both devices to test without a
direct path. The diagnostic checks for a relay candidate; it does not
transfer files or guarantee every network allows the other device.
A provider fallback over TLS/TCP port 443 can help on networks that
block UDP. No relay service or paid plan is configured by default.

Group pairing delivers network routes incrementally after sender approval,
rather than waiting for both browsers to finish collecting routes. Failed
attempts identify whether a route was absent locally, not received from
the peer, or could not connect. No network addresses are shown in the UI.
The relay settings and existing no-file-storage design are unchanged.

## Unified home page

Windows, Android and iPhone users open one page and pick One device or
Multiple devices at the top. The selector switches flows in place and
does not end an active pairing or remove a local download. Existing
group invite links and /direct links still select the correct mode.

### Direct one-to-one negotiation

Current browsers exchange ICE candidates incrementally after approval.
Mixed versions retain the previous complete SDP exchange. A direct
session is not removed until both browsers report their data channel
open, so a browser that opens more slowly can finish connecting.
No native app, camera access, or TURN provider is required when the
devices can reach one another directly.

### Automatic relay (owner setup, optional)

The browser includes the configured relay routes in its normal negotiation;
senders and receivers still use the same one-to-one or group code. Direct
network routes remain eligible. Relay is off by default. Only approved
devices can obtain a relay credential, and the fallback API is rate-limited.

Before enabling this on a public site, create a dedicated **Metered TURN
credential** in a project with a confirmed cap and **Disable credentials**
as its quota action. For a zero-cost deployment use a plan with no ability
to bill overage or a hard project cap below the plan's included quota.
Do not enable automatic top-ups. Begin with a small private test; relay
traffic can include both ingress and egress. Use expiring credentials and
revoke any leaked credential at the provider. WebRTC clients must receive
the scoped TURN username/password; never put a Metered account or project
API key in these settings.

Open ChatGPT → Sites → NearSend Direct → More actions → Settings. In
hosted environment variables, set:

- NEARSEND_TURN_USERNAME as a secret: the scoped TURN username.
- NEARSEND_TURN_PASSWORD as a secret: the scoped TURN password.
- NEARSEND_TURN_QUOTA_CONFIRMED = yes, only after the no-overage/quota check.
- Optional NEARSEND_TURN_URLS: comma-separated TURN URLs, if the dashboard
  specifies a different hostname. The default uses Metered global UDP/TCP
  relay URLs on port 443, including a TLS/TCP URL.

Save the settings and redeploy the current version. No credentials should
be pasted into chat or committed to source. For a functional test, try
a small file from a Windows browser to iPhone Safari on guest Wi-Fi;
if a relay is selected in one-to-one mode the Connected panel labels it
Encrypted TURN relay. Some managed networks block even TURN/TLS.
