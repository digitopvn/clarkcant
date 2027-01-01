# Installing and onboarding ClarkCant

> English (default) · [Tiếng Việt](installation.vi.md)

This document explains how to install a ClarkCant node on macOS, Linux or Windows, running directly
on Node.js or in Docker, including on a VPS with a domain name and HTTPS. Every path goes through
the same interactive onboarding step: `tools/setup.mjs`.

> This is still a bootstrap build, not a release. What works and what does not yet work is
> recorded in the [README](../README.md) and the [conformance table](conformance-traceability.md).

## Which setup fits

| You want | Setup | Where the work and the files are |
|---|---|---|
| Clark on one computer, for you alone | [Standalone laptop](#standalone-laptop) | On that computer. Nothing outside it can connect. |
| Clark on a server, used from any browser | [Headless server and a browser](#headless-server-and-a-browser) | On the server. A browser holds a sign-in and nothing else. |
| A server that can also work on your other computers | [Server with paired hosts](#server-with-paired-hosts) | The conversation is on the server. Each computer keeps its own files, keys and permissions. |

In all three the node serves its own page, starts without a display, sound device, GPU or Electron, and accepts
connections from the machine it runs on and nowhere else until you say otherwise.

## Requirements

| Component | Running locally | Running with Docker | Notes |
|---|---|---|---|
| Node.js 22.19+ (24 recommended) | required | needed to run onboarding | The runtime runs TypeScript directly |
| pnpm 12 via Corepack | required | no | The installer runs `corepack enable` itself |
| git | required | needed to clone; in the image | Clark works on a project in worktrees and shows its changes as diffs |
| Docker + Compose plugin 2.24+ | no | required | |
| bubblewrap (Linux) | recommended | in the image | Keeps Clark's commands inside their project. In Docker it also needs [an overlay](#keeping-commands-inside-their-project-in-docker) |

How to install Node.js per platform (the installer does not install Node or Docker itself, because
that is the machine owner's decision):

- **macOS:** `brew install node@24`, or fnm/nvm, or the installer from nodejs.org.
- **Linux:** `curl -fsSL https://fnm.vercel.app/install | bash && fnm install 24`, or your distribution's Node 24 package.
- **Windows:** `winget install OpenJS.NodeJS.LTS`, then open a new terminal.

**Keeping commands inside their project.** Clark runs a command so that it sees one project and not the rest of the
machine ([how](system-architecture.md#74-autonomy-execution-policy-host-preflight-guardrail-and-secret-broker)). On
Linux it uses `bubblewrap` when your distribution's package of that name is installed, and otherwise the kernel's user
namespaces, which some distributions and most containers refuse. macOS has what it needs. Windows has no equivalent.
Where it does not work, Clark asks before running a command, and the card it asks with lets you decide once for that
machine; Settings → Control shows the choice, says why isolation does not work, and is where you change it. Background
work that needs the answer waits for it in the inbox. To switch it off for a node, start it with `CLARKCANT_COMMAND_ISOLATION=off`.

## Quick install with one command

macOS / Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.sh | sh
```

Windows (PowerShell):

```powershell
irm https://raw.githubusercontent.com/digitopvn/clarkcant/main/tools/install.ps1 | iex
```

The installer checks git and the Node version, clones the repository into `./clarkcant` (change it
with the `CLARKCANT_DIR` variable, pick a branch/tag with `CLARKCANT_REF`), enables pnpm through
Corepack and then hands over to onboarding. If you run the installer inside an existing checkout,
it uses that checkout.

It is best to read the script before running it: download it, read it, then run `sh install.sh`.

## From an existing checkout

```sh
git clone https://github.com/digitopvn/clarkcant
cd clarkcant
node tools/setup.mjs          # or: pnpm onboard (once pnpm is available)
```

## Onboarding steps

Onboarding has five steps and writes nothing until the summary step; press `Ctrl+C` anywhere to
leave the machine exactly as it was.

1. **How to run the node**: `local` (Node.js on this machine), `docker` (Docker, loopback only) or
   `docker-public` (Docker behind Caddy with automatic HTTPS, for a VPS with a domain name).
2. **Machine check**: Node, pnpm/Corepack, git, Docker Compose. If a component required for the
   chosen run mode is missing, it stops and changes nothing.
3. **Model that answers the conversation**: DeepSeek, Google Gemini, OpenAI, OpenRouter or "no
   model yet". Provider and model must go together; the node does not pick a model on your behalf.
   The API key is entered hidden and is never shown again anywhere; leave it blank to keep the
   existing key or add one later.
4. **Identity and storage**: node label, gateway port (not asked in docker-public because Caddy
   takes 80/443), data directory (local) or domain name (docker-public).
5. **Summary**: confirm, then write `.env` (mode `600` on macOS/Linux), then optionally install
   dependencies and the web client (`pnpm install`, `pnpm run build`) or build the Docker image.
   Finally it prints the exact command to start the node.

Re-running onboarding is safe: values in the existing `.env` are used as defaults, and the other
lines and comments in the file are kept as they are.

### Non-interactive (CI, VPS bootstrap scripts)

```sh
DEEPSEEK_API_KEY=... node tools/setup.mjs --yes --mode docker \
  --provider deepseek --model deepseek-flash --label "vps clark"
```

With `--yes`, the key is read from the provider's environment variable so it never has to appear
on the command line. `node tools/setup.mjs --help` lists every option; `--dry-run` only prints the
summary.

## Standalone laptop

The node keeps its data in `~/.clarkcant` unless `--data-dir` names another folder, and onboarding offers the same one.
If your node's data is in the checkout's `.data`, where onboarding used to put it, keep adding `--data-dir ./.data` to
the commands here.

```sh
node apps/runtime/src/main.ts --label "my clark" --port 8765
pnpm clarkcant web code    # in another terminal
```

The second command prints a link that signs one browser in. Open it, and that browser stays signed in;
[Signing browsers in and out](#signing-browsers-in-and-out) says for how long. The node serves the page itself once
the web client is built, which onboarding does (`pnpm run build` by hand). `curl http://127.0.0.1:8765/health` says
whether the node is up.

This is also the local-only setup, and it needs nothing more: the node listens on `127.0.0.1`, with no account, no
domain and no open port. What leaves the computer is what you set up yourself, such as questions to the model provider
you chose and calls to services you connect.

## Headless server and a browser

Clark runs on the server, and you use it from a browser on any computer or phone. Work goes on when the browser closes,
and another signed-in browser carries it on.

1. Install on the server, with [the installer](#quick-install-with-one-command), [a checkout](#from-an-existing-checkout)
   or [Docker](#running-with-docker). Run the node as an ordinary user, under your service manager so that it comes back
   after a restart.
2. Choose how a browser reaches it:

   | Way in | Start the node with | Good to know |
   |---|---|---|
   | SSH tunnel | nothing extra | On your computer: `ssh -L 8765:127.0.0.1:8765 you@server`. Nothing new listens on the server's network. |
   | HTTPS in front | `--public-origin https://clark.example.com`, or `CC_PUBLIC_ORIGIN` | TLS ends at a proxy on the server. The proxy has to pass the `Host` header through unchanged, add the browser's address to `X-Forwarded-For`, upgrade WebSockets and not buffer answers. Without `X-Forwarded-For`, a few wrong codes from anyone pause signing in for everyone. Keep the node's own port closed to the network. The [Docker setup with a domain](#vps-with-a-domain-name-and-https) does all of this, and so do the examples [without Docker](#https-without-docker). |
   | Private network such as a VPN | `--host <the server's address on it> --trusted-network` | The node does not encrypt; the network has to. Browsers allow the microphone and the clipboard button only over HTTPS or on the computer running Clark, so voice needs one of the other two. |

3. On the server, run `pnpm clarkcant web code` in Clark's folder, or `docker compose exec clarkcant clarkcant web code`
   with Docker, and open the link it prints in your browser. The node prints the full command when it starts. If the
   tunnel uses another port on your computer, name the address you will open by adding `--origin http://127.0.0.1:9000`.
   On a private network, tell the command where the node listens by adding
   `--url http://<the server's address on it>:8765`.

The node refuses to start on any other address and says which of these to use. `--allow-public-bind` starts it all the
same, for a container whose port is published on loopback; browsers can then sign in only at a loopback address.

What is on which computer is listed in Settings → Devices & Voice. The server brings the project folders, commands,
terminals and model. The browser brings what it has: microphone, clipboard, file picker, notifications. When something
is missing, the list says so and what to do instead.

A file on your own computer stays in the browser until you send it. Before that, Clark shows the file, the name of the
server it would go to, that only this conversation uses it, and its size. An upload can be cancelled halfway and leaves
nothing on the server. If the page is reopened first, your text comes back and the file has to be picked again. If a
one-line message names a path such as `C:\Users\me\report.pdf` or `~/report.pdf`, Clark asks which computer you mean
instead of looking on the server. In a longer message it takes the path as one on the server.

### In a window of the desktop app

The desktop app can open Clark on the server too. In Settings → Devices & Voice, under **Clark on another computer**, paste
the link from step 3, or the server's address. It opens in a window of its own that names the server at the top. There Clark
uses the server's files and apps; the page in that window gets nothing from the desktop app, neither this computer's files
nor its screen. The first time a page there wants the microphone, the app asks you.

The app keeps the address, never the code, so next time you only press **Open**. **Forget** closes the window and removes
its sign-in from this computer, after which opening it needs a new code. The app opens `https://` addresses with a
certificate it can check, and plain `http://` only on this computer or a private network. The Clark on your own computer
stays as it is and stays the one the app starts with.

This is tested between two nodes on one Linux machine. Two separate computers, macOS and Windows have not been tested yet.

### HTTPS without Docker

A proxy on the server ends TLS and hands every request to the node, which goes on listening on the server alone. Use one
of the two below, with your own domain in place of `clark.example.com`, its DNS record pointing at the server, and ports
80 and 443 open.

Caddy gets the certificate and renews it by itself. It also does everything the node needs without being told. In
`/etc/caddy/Caddyfile`:

```caddy
clark.example.com {
	reverse_proxy 127.0.0.1:8765
}
```

nginx has to be told, and needs a certificate you already have, such as one from Certbot. In
`/etc/nginx/conf.d/clarkcant.conf`:

```nginx
server {
    listen 443 ssl;
    server_name clark.example.com;
    ssl_certificate     /etc/letsencrypt/live/clark.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/clark.example.com/privkey.pem;

    # The largest file a message can carry, as it is sent.
    client_max_body_size 40m;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Behind either, the node is started with `--public-origin https://clark.example.com`. This systemd unit starts it with the
server and again if it fails. In `/etc/systemd/system/clarkcant.service`:

```ini
[Unit]
Description=ClarkCant
Wants=network-online.target
After=network-online.target

[Service]
User=clark
WorkingDirectory=/home/clark/clarkcant
ExecStart=/usr/bin/node apps/runtime/src/main.ts --data-dir /home/clark/.clarkcant --public-origin https://clark.example.com
Restart=on-failure
RestartSec=5
# The node ends with 2 when it refuses how it was started. Starting it again would change nothing.
RestartPreventExitStatus=2

[Install]
WantedBy=multi-user.target
```

Here `clark` is an ordinary user whose checkout is in `/home/clark/clarkcant`; `command -v node` says where Node is on your
server. Then run `sudo systemctl daemon-reload` and `sudo systemctl enable --now clarkcant`. `journalctl -u clarkcant` shows
what the node prints, the command that signs in a browser included.

## Signing browsers in and out

| Command, on the computer running Clark | |
|---|---|
| `clarkcant web code [--label <name>]` | a link and a code that sign one browser in: once, within 10 minutes |
| `clarkcant web sessions` | the browsers signed in, with their names and when each was last used |
| `clarkcant web revoke <id>` | sign one browser out |
| `clarkcant web revoke --all` | sign every browser out |

From a checkout, `pnpm clarkcant` runs these, in Clark's folder. With Docker, put `docker compose exec clarkcant` in front.
The command finds a node whose data is in `~/.clarkcant` or in the checkout's own `.data`. For any other, add the node's
`--data-dir`, and `--url` if it does not listen on `http://127.0.0.1:8765`.

Only you can ask for a code, so run `web code` in a terminal of your own, outside ClarkCant. Clark's commands, its
agents and the terminals inside ClarkCant are marked with `CLARKCANT_AGENT_SHELL`: `web code` run there is refused and
asks the node for nothing, also when one of those terminals is the one you are typing in. On Linux, removing the variable
does not help a script started from such a shell. This guards the command, not the token: a program that can read
`identity.json` can still ask the node for a code itself. Where the machine holds Clark's commands to one project, they
cannot read the data directory.

- A browser is signed out after 7 days without use, and after 30 days in any case.
- Signing a browser out closes what it has open at once: the answer being written, voice and terminals. The work itself
  stays on the node.
- Settings → Devices & Voice lists the same browsers and can sign them out too.
- On the computer running Clark, the same place has **Add a phone**, in the desktop app and in the window the node's own
  address opens. It shows the one-time link as a QR code and as text, with the minutes left, and takes both off the screen
  once the link is used, has expired or is cancelled. It needs an address a phone can open: `--public-origin`, or
  `--trusted-network` with the phone on the same private network. Without one it says so instead. A browser that signed in
  with a code cannot add another; there, and on a server without a screen, use the command.
- If a code is refused as already used and it was not you, run `clarkcant web revoke --all`.
- A signed-in browser can do what you can do in Clark, terminals and commands included, so it can read any file the
  node's own account can. Signing it out does not take back what it has read. If a stranger was signed in, also end the
  pairing with your other computers, stop the node, replace the value of `localToken` in `<data-dir>/identity.json` with a
  new long random one and remove its `privateKey` entry, comma included, so the file stays valid JSON (the device key, which
  a new one then replaces), start it again and
  pair your other computers again. Then replace any other keys kept on that computer.
- At an `http://` address, your browser sends its sign-in to every web server under the same name, whatever the port. Don't
  open software you don't trust at the same `localhost`, `127.0.0.1` or server address in that browser.

The token in `<data-dir>/identity.json` (the `localToken` field) is the owner's own key for the command line and the
[API](open-interfaces.md). It does not expire, so never give it to a browser or put it in a link. Whoever can read the
data directory can act as the owner.

## Server with paired hosts

A server cannot open a folder or an app on your laptop. For that, run a node on the laptop too and pair the two. The
conversation stays on the server; each computer keeps its own files, keys and permissions, and does only what its own
owner allowed for the other.

- Install each computer as above, each with its own data directory. Never copy one node's data directory to another
  computer that will run beside it: both would claim to be the same node.
- Each node has to reach the other's address. Put both on the same private network and start each with
  `--host <its address on it> --trusted-network`. An `https://` address is accepted as well, but pairing over one has not
  been tried against a real certificate.
- To pair, open Settings, Devices on both computers. Make a pairing code on one and paste it on the other. Compare the
  number the two screens show, then confirm on both. When Settings says the other computer runs an older version that
  shows no number, update Clark there and pair again: without the number nobody can tell whether what the two sent was
  changed on the way. Settings also marks a plain `http://` address, where others on the network can read what the two
  computers send unless a VPN carries it. [Distributed runtime](distributed-runtime.md#4-bootstrap-and-pairing)
  describes what happens underneath.
- A paired computer may still do nothing for the other until its own owner says so. On the computer that is to do the
  work, open Settings, Devices, press **Let it work here** under the other computer, choose a project or a folder, and
  whether it may only look or also change files. Asking Clark there does the same. Neither way lets another computer into
  Clark's data folder, or into a folder that contains it (a home folder, as in the service
  example above): that folder has the node's token and your conversations. Settings also shows what the other may
  run there, and until when. Adding or changing a folder there keeps what only your words can give: how much may be sent
  back, and acting outside the files.
- **Stop allowing** takes that back. Work that has not started will not start, and the other computer is told. Work already
  running finishes unless you stop it; Clark says how much there is. **Allow again as before** undoes it.
- To stop trusting a computer, choose Stop pairing in the same place.

Pairing is tested between two nodes on one machine. Two separate computers have not been tested yet; the
[conformance table](conformance-traceability.md) records it.

## Working on the interface

`pnpm dev:web` serves the page from source at `http://127.0.0.1:5173`, for changing the interface itself. It is another
origin, so a sign-in code does not work there. Open it with
`?gateway=http://127.0.0.1:8765&token=<localToken>` against a development node; the page takes both out of the address
when it loads.

Widgets open in frames the node serves, and only the node itself may embed them unless
`CC_APP_ORIGIN` names the interface's origin. Local setup writes `CC_APP_ORIGIN=http://127.0.0.1:5173`
for `pnpm dev:web`; set it yourself if the interface runs anywhere else. The node refuses to start
when the value is not a bare `http(s)` origin.

To work on the desktop shell, one command starts the node, the Vite dev server and Electron
together, and the window reloads when the renderer changes:

```sh
pnpm dev:desktop --data-dir ./.data [--env-file <path>]
```

Ctrl+C stops all three.

To test a [private dashboard preview](browser-computer-use.md#return-a-masked-preview-to-a-conversation), append `--dashboard-review <absolute-json-path>` in an interactive terminal. A missing or invalid binding leaves public captures available.

## Running with Docker

Templates: [`docker-compose.yml`](../docker-compose.yml),
[`docker/compose.public.yml`](../docker/compose.public.yml), [`docker/Caddyfile`](../docker/Caddyfile).

```sh
node tools/setup.mjs --mode docker
docker compose up -d
docker compose exec clarkcant clarkcant web code    # a link that signs one browser in
docker compose logs -f clarkcant
```

- The port is only published on `127.0.0.1`. The node inside the container binds `0.0.0.0` because
  the container's loopback is not reachable from the host; it is the publish address that keeps
  the node private. Publishing it on another address does not let a browser sign in there.
- With another published port, name it: `clarkcant web code --origin http://127.0.0.1:<port>`.
- `.env` is read at run time through `env_file` and never ends up in the image (`.dockerignore`
  excludes it).
- Data (identity, database, blobs, transcripts) lives in the `clarkcant-data` volume. Losing the
  volume means losing the node's identity; [back it up](#backing-up-and-restoring) before deleting or moving it.

### Working on your own project folders in Docker

In Docker, Clark sees only the folders you mount. Name them in a `docker-compose.override.yml` next to
`docker-compose.yml`; `docker compose up -d` reads it by itself, and a command that names files with `-f` needs it named too:

```yaml
services:
  clarkcant:
    volumes:
      - /home/you/projects:/projects
```

A project has to belong to the user the container runs as: `node`, user number 1000. That is also the number of the first
user on many Linux computers (`id -u` prints yours), and then there is nothing to do. Git opens a project only for its
owner, and refuses any other with `detected dubious ownership`. Clark then starts nothing, says whose folder it is and
shows the command that hands it over:

```sh
docker compose exec -u root clarkcant chown -R 1000 /projects/atlas
```

This changes the owner on your computer too, so a user with another number may need `sudo` to edit those files there. To
keep a folder yours, mount a separate clone for Clark instead. Clark changes neither the owner nor Git's safety setting for
you. Listing the folder under Git's `safe.directory` does not help: Clark reads projects without the computer's own Git
settings.

### Keeping commands inside their project in Docker

The image contains `bubblewrap`, but Docker's defaults refuse the namespaces it needs. Started as above, the node works,
and Clark asks before running a command because nothing holds it inside its project: it could reach every project and all
of the node's own data in the container. To let Clark isolate commands there, add
[an overlay](../docker/compose.isolation.yml):

```sh
docker compose -f docker-compose.yml -f docker/compose.isolation.yml up -d
```

With `docker run`, the same is `--security-opt seccomp=unconfined --security-opt apparmor=unconfined
--security-opt systempaths=unconfined`. All three are needed: Docker's seccomp filter blocks making namespaces and
mounts, its AppArmor profile denies mounts, and the kernel refuses a new `/proc` while parts of the container's are
masked. No capability is added and the node still runs as an ordinary user.

This loosens what holds the container itself, so choose it when keeping projects apart from each other matters more to
you. Settings → Control says whether it worked. A host that restricts unprivileged user namespaces can still refuse:
Ubuntu 23.10 and later do when `sysctl kernel.apparmor_restrict_unprivileged_userns` prints `1`. These options follow
Docker's published profiles and were checked against the kernel's rules outside Docker; they have not been tried with a
built image yet.

### VPS with a domain name and HTTPS

1. Point the domain's DNS record at the server's IP; open ports 80 and 443.
2. Run `node tools/setup.mjs --mode docker-public` (asks for the domain name and stores it in
   `CLARKCANT_DOMAIN`).
3. Start:

   ```sh
   docker compose -f docker-compose.yml -f docker/compose.public.yml up -d
   ```

4. Let your browser in, with the link this prints:

   ```sh
   docker compose -f docker-compose.yml -f docker/compose.public.yml exec clarkcant clarkcant web code
   ```

This overlay removes the node's port from the host and only allows access through Caddy (TLS
issued and renewed automatically). It also tells the node its public address (`CC_PUBLIC_ORIGIN`), the only
one browsers can sign in at. Anyone can load the page there; reading or doing anything takes a signed-in
browser or the owner's token.

## Editors that ship with ClarkCant

A node installs the editors that come with ClarkCant when it first starts: documents and text files, spreadsheets,
design canvases and slides. No network or marketplace is needed. Remove any of them in Settings → Extensions; it stays
removed after restarts and updates, and can be restored there. Updating ClarkCant updates the ones you kept, and their
widgets keep what you made. If your execution policy asks before every effect, the install or update waits in the inbox
for your answer. While an update waits, and if you say no or a rule refuses it, the copy you have keeps working. To
install none, set `CC_BUILTIN_PACKAGES=off`; editors installed before keep working until you remove them.

## Updating

```sh
git pull
node tools/setup.mjs                        # keeps .env, reinstalls dependencies or rebuilds the image
pnpm clarkcant backup    # before the new version starts
```

Then restart the node, or run `docker compose up -d` with Docker. Setup prints the [backup](#backing-up-and-restoring)
command for your folder, or for Docker. It is safe while the older version still runs, and it copies data from a version
that had no such command.

If git refuses because of local changes to `packages/widget-cli/src/cli.ts` that you did not make, run
`chmod a-x packages/widget-cli/src/cli.ts` and try again. Setting up 0.3.0-beta.3 or older on Linux or macOS marked that
file as executable, which git counts as a change. The command leaves its content alone.

On Linux and macOS a new data directory is closed to the computer's other accounts, and so are the database and the
identity file of an older one. The rest of an older directory keeps the access it had. If other people use the computer,
close it once: `chmod 700 .data`.

Browsers stay signed in. A page left open from before asks to be reloaded if it is too old for the node. An update moves
the database forward, and the database writes down the oldest version of Clark that may still open it. Where an update only added something the older
version never reads, going back is starting the older version. Where it changed more, the older version says so, changes
nothing and stops, and going back means restoring the backup made before the update. This holds from database version 57
on, the first that writes it down: a version of Clark from before that does not know the record, so go back to one only
with the backup.

Clark makes that backup itself. The first start of an update that shuts the older version out copies the data directory
to `backups/before-update-<time>` before it changes anything, so with a lot of data it takes some minutes. The log and a
message in the inbox give the command that puts it back: run it before you check out the older version, which may not
have it. Where the command holds a path under your home folder, which the inbox never shows, the message points to
Settings → Experience → Backups for it instead. Only the newest of these copies is kept. The ones you made yourself stay, and so does one you give another name.
An update that only adds something makes no copy.

When an update is interrupted, Clark checks the entire backup before reusing it. If the copy is damaged and
the original data is still compatible with the older version, Clark makes a new copy. Once an irreversible step
has run, Clark stops on a damaged copy. Keep both folders and recover the original backup before retrying.

When the copy cannot be made, because the disk is too full or another Clark still uses the data, the start stops, changes
nothing and says why. In a container, where Clark is started again the moment it stops, a backup that failed part way
keeps it waiting 15 minutes before it stops, so that it does not copy everything over and over; restart it once you have
fixed the cause. If you want the update without a backup, add `--update-without-backup` to one start:

```sh
node apps/runtime/src/main.ts --update-without-backup

# With Docker: stop the running one, run it once like this, stop that with Ctrl+C once it says it is listening,
# then start it as usual
docker compose stop clarkcant
docker compose run --rm clarkcant --data-dir /data --update-without-backup
docker compose up -d
```

This is the only update path today. Clark has no self-updater, no packaged app and no stable release yet. `dev` publishes
betas as source: check out their tag to run one, and the next tag instead of `git pull` to update it
([source betas](releases.md#source-betas)). Versioning, the channels and
the planned signed releases are described in [releases](releases.md). To see what the
installed version changed, ask Clark "what's new?", type `/changelog`, or open Settings → Experience → Version & what's
new. Onboarding rebuilds the notes of every published release this checkout's tags reach, so running it after
`git pull` brings the notes of the releases the pull fetched (restart the node to read them); Docker onboarding does
not refresh them. Clark names the commit the notes reach; changes after the newest release are not listed. A shallow
clone (`git clone --depth`) holds no release history, so it shows the notes committed with the checkout until
`git fetch --unshallow --tags`; the installer clones with `--filter=blob:none` to avoid that. Details:
[releases](releases.md#the-changelog-in-clark).

### Trying a beta

The first start of a beta moves the database it is given forward. An older Clark may refuse a newer database, and one from
before database version 57 opens it unaware and can misread it. So give the beta a data folder of its own:
`node tools/setup.mjs --data-dir ../clarkcant-beta-data` sets it, and the start command it prints carries the same
`--data-dir`. That is a new, empty node.

To try the beta on your own data, or with Docker, leave out `--data-dir` and run the
[backup](#backing-up-and-restoring) command that setup prints before you start the beta.

To go back:

1. Stop the beta.
2. If it ran on your own data, restore the backup now, while the beta is still checked out: 0.2.1 has no such command.
3. Check out the version you had and run `node tools/setup.mjs --data-dir` with your earlier folder (`~/.clarkcant`, or
   the checkout's `./.data` if your node has lived there). If git refuses, see [Updating](#updating).
4. Start it. What you did in the beta stays in the beta, or in `backups/before-restore-<time>`.

## Session files from an earlier version

The files under `sessions` record what past workers did. Clark never reopens one to continue it: every worker starts a
new session, and an older file is only read, line by line, including entries the current Pi SDK no longer writes. So an
update that moves to a newer Pi needs no conversion step and does not rewrite these files.

## Backing up and restoring

A node is its data directory: `identity.json` (which node this is, the owner's token and the
private half of the device key), `node.sqlite` (conversations,
tasks, settings, the keys you gave Clark in the app), `blobs` (files you sent), `sessions` and `locks` (the pinned dependencies of installed
packages). A backup holds these in readable form, so keep it to yourself. The project folders Clark works in are not part
of it.

Clark can keep running while it is copied:

```sh
# From the checkout; add --data-dir if your node's data is not in ~/.clarkcant
pnpm clarkcant backup

# With Docker
docker compose exec clarkcant clarkcant backup
```

Or press **Back up now** in Settings → Experience → Backups. Both write a folder named after the time it was made into
`backups` in the data directory, and say how to go back to it. The rest of the command:

| Command | What it does |
|---|---|
| `clarkcant backup --to <folder>` | makes the copy inside a folder somewhere else, such as on another disk |
| `clarkcant backup list` | lists the copies in the data directory |
| `clarkcant backup check <name or folder>` | says whether a copy is complete, and changes nothing |
| `clarkcant backup restore <name or folder>` | puts a copy back |

- **The copies are on the same disk as the data**, and with Docker in the same volume. Keep one somewhere else too:
  with `--to`, or from Docker with `docker compose cp clarkcant:/data/backups ../clarkcant-backups`.
- **Not in a copy:** earlier copies, sign-ins, the profiles of the browser Clark drives, and `.env` in the checkout, which
  holds the provider keys from onboarding. Copy `.env` yourself.
- **Links:** a link right in the data directory, such as a `blobs` you keep on a larger disk, is followed and its files are
  copied. A link further down is copied as a link, never as what it leads to. That holds too when a package service puts
  one there while the copy is being made: what changed under the copy is named as not copied. A copy with a link where a
  file should be is damaged, and is not restored, and so is one that lists something no copy holds, such as the database
  or `web-sessions.seal`. A restore does not make a link where a package service's folder goes
  (`services/<package>/<facet>`), or one outside that folder that leads out of the data directory, unless the data
  directory already has that very link, and says which it left out. On Windows a file can only be checked after it is opened, so this guard
  is weaker there than on Linux and macOS.
- **Where the command looks:** in `~/.clarkcant` and in the checkout's `.data`, unless `--data-dir` names another folder.
  When both hold data it asks which one you mean.
- **What cannot be copied** is left out and named, and the rest is copied: a file or folder the command may not read; a
  pipe or a socket; a name, or where a link leads, that is not text (UTF-8); a folder nested more than 256 deep; a path
  too long to be restored; and, in what package services keep (`services/`), a file larger than the free space left for
  it. When the disk cannot hold everything services keep, each service gets an equal share of it, so that one cannot
  crowd out the others. A file that is being added to is copied as far as it went when the copy reached it.
- Do not copy the data directory by hand while Clark runs. A database copied while the node writes to it can open without
  an error and still be wrong.

To go back, stop Clark, restore, and start the same version of Clark or a newer one:

```sh
# From the checkout, with the node stopped
pnpm clarkcant backup restore 2026-12-24T13-30-05Z

# With Docker
docker compose stop clarkcant
docker compose run --rm --entrypoint clarkcant clarkcant backup restore 2026-12-24T13-30-05Z
docker compose up -d
```

The command checks the copy first. It changes nothing when the copy is damaged, was made by a newer Clark, or Clark is
still running. What was there before is kept in `backups/before-restore-<time>`; delete it when you no longer need it. To
move to another computer or a new volume, put the copy where the command can read it and name its folder instead, with
`--data-dir` for the folder Clark starts with. Run it as the account Clark runs as: that account alone can open what is
put back.

A restore that is cut off while it moves things, by a power cut or a killed process, is finished by the next start of
Clark, before it opens anything: the whole copy was checked before the first file moved. The log and a message in the
inbox say so, and what was there before is still kept. When it cannot be finished, Clark does not start and says why, so
it never begins again with no data; fix what it names and start it again, or restore a backup again, which also works
then. Nothing is deleted on the way.

A data directory you copied with another tool while Clark was stopped works as well: unpack it into an empty folder.

- **What you took back since is there again**, such as a computer you unpaired or a key you removed. Take it away again.
- **Every browser has to sign in again** after going back, because the copy is from before some of them signed in or out.
  Rolling back a whole disk or virtual machine looks the same as never having stopped, so run
  `clarkcant web revoke --all` after that.
- **Never run the original and the copy at the same time.** They are the same node, to your browsers and to paired
  computers.

### Other accounts on the same computer

A data directory Clark makes can only be opened by your account. One from 0.3.0-beta.4 or older, or one you made yourself,
may be open to the computer's other accounts, and the files you sent Clark with it. Clark leaves it as it is, because you
may share it on purpose, and tells you once in the inbox. To close it, also while Clark runs:

```sh
pnpm clarkcant status --private
```

On Windows, who may open a folder is set in its Properties, under Security. The command says so there and changes nothing.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `corepack` not found | Node.js 25+ no longer bundles Corepack: `npm install -g corepack`. |
| `corepack enable` fails | It needs write access to the Node directory: run it with `sudo` (macOS/Linux) or an administrator PowerShell. |
| `pnpm install` refuses a new package | The `minimumReleaseAge` policy (24 hours) in `pnpm-workspace.yaml`, not a network error. |
| The node reports the model is not reachable | The provider's key is missing from `.env`; re-run onboarding and enter the key. |
| `Refusing to bind ...` | The node was given a network address and nothing that protects it. The message lists the options; [Headless server and a browser](#headless-server-and-a-browser) explains them. |
| The page says Clark doesn't take browsers at this address | The address in the browser is not one the node was started with. Open the declared address, or restart the node with `--public-origin` set to the one you use. |
| The address answers `NO_WEB_BUILD` | The page has not been built in this checkout: `pnpm run build`, then restart the node. |
| A code is refused | It was used already, is older than 10 minutes or was mistyped. Get a new one with `pnpm clarkcant web code`. |
| Voice says it needs HTTPS | Browsers give the microphone only to HTTPS pages and to pages on the computer running Clark. Use HTTPS or an SSH tunnel. |
| Port 8765 is already in use | Find the old process (`lsof -i :8765`, `ss -ltnp`, `netstat -ano` on Windows) and stop it, or change the port during onboarding. |
| Clark says a project belongs to another user | Git opens a project only for its owner. Run the command Clark shows; [Working on your own project folders in Docker](#working-on-your-own-project-folders-in-docker) explains it. |
| Caddy cannot obtain a certificate | DNS does not point to the right place yet, or ports 80/443 are blocked; see `docker compose logs caddy`. |
| Windows blocks running scripts | `powershell -ExecutionPolicy Bypass -File tools\install.ps1`. |
