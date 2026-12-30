# Odds site starter

A small website you can put on an Owlets server in a few minutes: an odds board and a player
props board, fed by the server's Owls data add-on. It is meant to be forked. Change the name,
the colours, the pages, add your sportsbook links, and it is your site.

What a visitor gets:

- `/` and `/nba`, `/nfl`, ...: the odds board. The next 60 games by start time, with the best
  moneyline, spread and total on each side and the book that has it.
- `/nba/game/<game>`: one game. Every book's price for each market, the best marked, and each
  player's main prop line.
- `/nba/props`: the player props board. One game at a time, by category and player: the line
  and each book's over and under price, the best marked. Filters for game, category and player.
- Every board says when it was last updated and how often its prices refresh, refreshes
  itself without a reload, and says so plainly when prices have stopped updating.
- Optional members (see [Members](#members-sign-ups-and-payments)): visitors log in with
  Discord or Google, and can pay a monthly membership on Stripe Checkout. The player props
  are then for members.

What it is made of: Node.js 22, no dependencies, no build step. One server (`server.js`), HTML
drawn on the server, one stylesheet, one small script. About 3,200 lines of JavaScript
(`server.js`, `demo.js`, `src/` and `public/site.js`; the tests are another 5,000) and 800 of
CSS, which you can read in a day. (The optional looks are another 1,000 of CSS.)

## Where the data comes from

From the Owls data add-on of your Owlets server, and from nowhere else. A server with the
add-on runs a small data service on itself, at `http://127.0.0.1:7777`, and this site reads
that. There is no key in this code and no setting for one: the data service holds it.

The site asks the data service for each sport's odds and player props, keeps the latest
answer in memory, and draws every page from that. A visitor never causes a request to the data
service, so what the site spends of your data plan does not depend on your traffic. How often
it asks depends on your settings and on your data plan's monthly allowance: see "How often
prices refresh" below.

What the site shows depends on the add-on's data plan:

| Data plan | Odds board and game pages | Player props |
|---|---|---|
| Bench | yes | no: the props page says they are not available on this site |
| Rookie, MVP, Hall of Fame | yes | yes |

You do not tell the site which plan you have. It asks for player props once. If the data
service answers that the plan does not include them, the props page and the game pages say
so, the rest of the site works, the log says why (once), and the site asks again every 15
minutes, so an upgrade shows up by itself. That check spends nothing of the allowance. To leave
player props out altogether, set `PLAYER_PROPS=off`.

On a server without the add-on the site still starts. Every board then says "No prices to
show. Prices cannot be shown on this site right now.", and the log says why, once:
`[poller] No Owls data on this server: the data service says this server was ordered without
the data add-on, which is chosen when a server is ordered at owlets.app. The site shows no
prices until it has data.`

## Put it on an Owlets server

Order the server with the Owls data add-on. Then, in the server's dashboard, under Deploy:

1. **Repository**: `<this repository's address>`, that is, the public address of the copy you
   deploy from (your fork of this starter, for example).
2. **Branch**: `main`.
3. **Website, port your code listens on**: `3000`.
4. **Environment variables**: add any of the settings below. None is required. `SITE_NAME`
   and `SPORTS` are the two most people start with.

Press **Save and deploy**. The server fetches the code, runs `npm ci` and `npm start`, and
your site answers at the server's address. Add a domain in the same place to get HTTPS.

The server runs the app as root. So `npm start` runs the site under Node's permission model
(`node --permission --allow-fs-read=. server.js`): it may read the files in its own folder and
nothing else on the disk, and it may not write files or start other programs. The model does
not cover the network: the site answers visitors and reads the data service, and its code
could reach any address. Node's documentation calls the model a seat belt for code you trust,
not a sandbox: code written to get around it can. If you add code that needs more, change the
start script in `package.json` to allow just that.

To work on it on your own machine: `npm run demo`, then open the address it prints. That
runs the site on sample data (a few games recorded at about 04:57 UTC on 2026-12-15, the
evening of December 14 in the US, with a pretend data service on your machine), which is
enough to restyle it and add pages. The prices in it are old: it is for development, not for
a public site. To run the tests: `npm test`.

## Settings

All are environment variables and all are optional. A value the site cannot use does not
stop it: the default applies and one line in the log says which setting and why
(`[settings] THEME="neon" is not one of auto, light, dark. Using auto.`). The one exception is
an address the machine cannot listen on: a `PORT` another program already uses, or a `HOST`
that is not one of this machine's addresses. Then the site logs `[site] could not start: ...`
and exits, and the server starts it again a few seconds later.

| Setting | What it does | Default | Example |
|---|---|---|---|
| `SITE_NAME` | The name in the header and in page titles. | `Odds board` | `Sharp Side` |
| `SPORTS` | The sports shown, in menu order. The first is the home page. Choices: `nba`, `ncaab`, `nfl`, `nhl`, `ncaaf`, `mlb`, `soccer`, `tennis`. | `nba,nfl,nhl,mlb` | `nfl,ncaaf` |
| `BOOKS` | The sportsbooks to compare, in column order. Book keys as the feed names them. | every book | `draftkings,fanduel,betmgm,caesars` |
| `ODDS_FORMAT` | `american` (-110, +150) or `decimal` (1.91, 2.50). | `american` | `decimal` |
| `TIMEZONE` | The time zone game times are shown in. An IANA name. | `America/New_York` | `America/Chicago` |
| `THEME` | `auto` follows each visitor's device, or always `light` or `dark`. | `auto` | `dark` |
| `ACCENT` | Your one colour, as hex. Used for the best-price mark, the current tab and focus. It is adjusted, if needed, so text in it stays readable. | a deep green | `#b3261e` |
| `LOOK` | A finished design for the whole site: `sundown`, `matchday`, `halfcourt`, `blue-line`, `blacktop` or `ninth-inning`. See [Looks](#looks). | the plain site | `sundown` |
| `BOOK_LINKS` | Your links to sportsbooks, as JSON: book key to an `https://` address. That book's prices and name then link there, marked `rel="sponsored noopener"`. | none | `{"draftkings":"https://example.com/go/dk","fanduel":"https://example.com/go/fd"}` |
| `FOOTER_NOTE` | A line of plain text at the top of the footer. Up to 300 characters. | none | `Picks are opinions, not advice.` |
| `SITE_URL` | Where the site lives, for the sitemap and canonical links. | the address each request arrives on | `https://sharpside.example` |
| `PORT` | The port to listen on. An Owlets server sets it for you. | `3000` | |

Less common:

| Setting | What it does | Default |
|---|---|---|
| `ODDS_SECONDS` | The fastest the site asks for one sport's odds, in seconds (10 to 3600). The monthly allowance can make it slower, never faster. | `30` |
| `PROPS_SECONDS` | The fastest the site asks for one sport's player props, in seconds (30 to 3600). The same applies. | `90` |
| `PLAYER_PROPS` | `on`, or `off` to leave player props out: no requests for them, no props pages or links. | `on` |
| `RATE_LIMIT_PER_MINUTE` | Pages one visitor address may load a minute (5 to 6000). | `40` |
| `CLIENT_IP_HEADER` | Only if another proxy sits in front of your server (Cloudflare: `CF-Connecting-IP`): the header that holds the visitor's address. Set it only if nothing but that proxy can reach your server, because anyone else could write the header themselves. | none |
| `HOST` | The IP address to listen on. On an Owlets server keep `127.0.0.1`: the server's web proxy (Caddy) passes visitors to the site there, and `::1` would leave the website unreachable. Use `0.0.0.0` only on other machines where nothing sits in front of the site. A name such as `localhost` is not accepted. | `127.0.0.1` |
| `OWLS_INSIGHT_BASE_URL` | For development and tests only: the port of a pretend data service on your own machine (`npm run demo` sets it). Only an `http://127.0.0.1:<port>` or `http://localhost:<port>` address is accepted. On an Owlets server leave it alone. | `http://127.0.0.1:7777` |

When a tie makes two books the best price, the board names the one you have a link for.

## Members: sign-ups and payments

Both are off until you give their settings. On an Owlets server the dashboard's **Add** list
sets them for you: you paste the keys, it saves them as the settings below.

- **Sign-ups.** Visitors log in with Discord or Google, with your own app from each one's
  developer page. The player props are then for members, on the props pages and on each game
  page: a logged-out visitor sees a page that asks them to log in. The odds stay open to
  everyone.
- **Payments** (needs sign-ups). A monthly membership at your price, paid on Stripe Checkout
  into your own Stripe account: the money goes to you, and nothing here takes a share. The
  player props are then for members who have paid. Members pay by card (Apple Pay and Google
  Pay included), and change or cancel on Stripe's own page, from their Account page.

| Setting | What it does |
|---|---|
| `MEMBERS_SECRET` | At least 32 random characters. The login cookie is signed with it; anyone who has it could make one. Changing it logs everyone out. |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET` | Your Discord application's OAuth2 client ID and secret (discord.com/developers). Add the redirect `https://<your domain>/auth/discord/callback` there. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Your Google OAuth client, of the type "Web application" (console.cloud.google.com, APIs & Services, Credentials). Add the redirect `https://<your domain>/auth/google/callback`. |
| `MEMBERS_STRIPE_KEY` | Your Stripe secret key. Better, a restricted key (`rk_...`) with write access to Checkout Sessions, Customer portal, Prices and Products, and read access to Subscriptions. A test key (`sk_test_`, `rk_test_`) takes test payments only, and the site says so. |
| `MEMBERS_PRICE` | The monthly price in US dollars, from 1 to 999.99, such as `9.99`. |

Good to know:

- **A domain.** Google only sends visitors back to an `https://` address with a domain name,
  so give the server a domain (the dashboard's Website part) before turning on Google log in.
  Set `SITE_URL` to it too: logging in then always starts there (a visitor on another of
  your addresses is moved to it first), so Discord and Google send them back to the address
  you registered with them, and Stripe too. If you change the domain, change `SITE_URL` and
  the redirects at Discord and Google together (on Owlets: Sign-ups, Change, Save).
- **Nothing is stored on the server.** The login is a cookie signed with `MEMBERS_SECRET`
  (30 days). Who has paid is asked of Stripe: each membership carries the member's login in
  its metadata (`owlets_login`, such as `discord:80351110224678912`), and the answer is kept
  in memory for 5 minutes (1 minute for "not paid"). After paying, the member's Stripe
  customer is kept in their login cookie too, and later checks list that customer's
  memberships, which Stripe answers at once. A cancelled membership therefore closes the props
  within about 5 minutes. When Stripe cannot be reached, a member it said had paid keeps
  access, and anyone else is told to try again in a minute and is not offered Join, so no one
  pays twice.
- **One price in your Stripe account.** The first Join makes a monthly price named after your
  site, with the lookup key `owlets_members_usd_<cents>_month`, and every Join uses it. A new
  `MEMBERS_PRICE` makes a new price for new members; members who joined earlier keep paying
  theirs until you move them in your Stripe dashboard.
- **Stripe's customer portal.** Members change or cancel on it, so save its settings once in
  your Stripe dashboard (Settings, Billing, Customer portal), in test mode and live mode alike.
  Until then the Account page says managing a membership is not available.
- **Stripe's API version.** The site names the version it is written for (2025-03-31) on
  every call, so it works the same whatever your account's own default is.
- **One Stripe account per site.** Two sites on one Stripe account at the same price share
  its price (named after the first), and a membership paid on one opens the other.
- **A stolen login.** Logging out removes the cookie from that browser only. To end every
  login at once, change `MEMBERS_SECRET`.
- **Your members are yours.** Their names, emails and payments are in your Discord or Google
  app and your Stripe account. Say so in your site's own privacy notice.

## How often prices refresh

Your data plan allows so many requests a month, and every program on your server that reads
Owls data shares that allowance. The site makes it last:

- `ODDS_SECONDS` and `PROPS_SECONDS` are the fastest pace you want. The allowance can only
  slow it down.
- Most answers from the data service say how many requests are left this month and when the
  month starts again. Some answers are charged but come without the count (an answer with no
  games for a sport out of season, a server error, a request left without an answer), so the
  site counts those itself. A date to start again more than 32 days away is not believed. From
  that the site works out a pace that lasts until then, keeping a tenth of what is left in
  reserve. If your settings would spend more, every interval is stretched by the same factor.
  If they spend less, or the plan has no monthly limit, the settings are the pace.
- It reads this again with every answer that carries the count, so it follows by itself when
  a new month starts, when you change plan (except during the pause below that keeps the last
  requests: restart the site after a move to a bigger plan), or when another program on the
  server spends from the same allowance. A count that falls faster than any plan lets a key spend (a move to a
  smaller plan) starts the reckoning again; it is not taken for other programs' spending. What
  the others spend, measured over a day at least, is left for them: up to half of what is left
  during the first day it watches them, up to nine tenths after. So if another program spends
  most of the key (nine tenths or more), the allowance still runs out before the month does:
  give that program its own data key.
- A sport whose last answer had no games (out of season) is asked four times less often.
- While no answer has said what is left (every sport out of season, and no player props on the
  plan), the site keeps under the smallest plan's 10,000 requests a month, and says so in the
  log.
- Each board and game page says how often its prices refresh at the current pace, for example
  "Prices here refresh about every 4 minutes." A game page that shows player props gives both
  paces.

These are the paces measured in simulations of a whole 30-day month (`test/month.test.js`
prints this table), with the default settings, the allowance starting full and nothing else on
the server spending it. The times are between two refreshes of one sport's odds, and of its
player props, averaged over the month.

| Data plan (requests a month) | Sports | Player props | Odds refresh every | Props refresh every | Requests used in the month |
|---|---|---|---|---|---|
| Bench (10,000) | 1 | no | 4 min | - | 9,998 |
| | 4 | no | 17 min | - | 9,998 |
| | 8 | no | 35 min | - | 9,998 |
| Rookie (75,000) | 1 | no | 35 s | - | 74,186 |
| | 4 | no | 2 min | - | 74,998 |
| | 8 | no | 5 min | - | 74,998 |
| | 1 | yes | 46 s | 2 min | 74,939 |
| | 4 | yes | 3 min | 9 min | 74,998 |
| | 8 | yes | 6 min | 18 min | 74,998 |
| MVP (300,000) | 1 | no | 30 s | - | 86,400 |
| | 4 | no | 35 s | - | 296,747 |
| | 8 | no | 69 s | - | 299,994 |
| | 1 | yes | 30 s | 90 s | 115,200 |
| | 4 | yes | 46 s | 2 min | 299,756 |
| | 8 | yes | 92 s | 5 min | 299,998 |
| Hall of Fame (no monthly limit) | 1 | no | 30 s | - | 86,400 |
| | 4 | no | 30 s | - | 345,600 |
| | 8 | no | 30 s | - | 691,200 |
| | 1 | yes | 30 s | 90 s | 115,200 |
| | 4 | yes | 30 s | 90 s | 460,800 |
| | 8 | yes | 30 s | 90 s | 921,600 |

In every one of these months the site was never refused for the month or for the minute, and
no board said "not updating" while the data service was answering. Where the settings would
have spent more than the allowance, the site used at least 98.9% of it. It was never refused
either, and never said "not updating" falsely, when it started with 9,000 requests left and 3
days to go, beside another program spending 30%, 60% or 85%
of the month (on Bench, 4 sports: the site then used 6,999, 3,999 and 1,499 requests, and the
two together 9,997 or 9,998 of 10,000), when restarted every hour for a day, and with sports
out of season whose answers come without the count: Bench with only MLB, out of season all month, used 8,710
requests in the month, and with its only sport going out of season on day 10 it used 9,998
of 10,000. Started with 200 requests left and 20 days to go, it used 199, all but the one it
keeps back, and was never refused: with only that one left and 1.4 hours to go, it paused and
sent nothing more until the month started again.

These runs jump from one request to the next. Run in steps of a minute instead, the months
beside another program end the same way at 30% and 60% (at 60%, one board said "not
updating" in the last 3 minutes, with nothing left to fetch), but not at 85%: in the last 45
minutes most of what was left was kept for that program, so two of the four boards said "not
updating" for 15 and 35 minutes, and about 7 minutes before the reset the two together had
used the whole allowance. That program was refused once, and so was the site, which then
paused until the new month (a refusal spends nothing).

At the fastest pace, the busiest minute measured was 3 requests with 1 sport, 12 with 4 and 24
with 8 (player props on), and 2, 8 and 16 without player props. Each plan also has a limit a
minute (Bench 20, Rookie 120, MVP 400, Hall of Fame 1,000); in these runs the busiest minute
stayed far under it.

The first lines the site logs say the fastest pace, then the pace the allowance sets:

```
[poller] 4 sports (nba, nfl, nhl, mlb) from the Owls data service on this machine: at the fastest, odds every 30 s and player props every 90 s = 10.7 requests a minute. Slower when the data plan's monthly allowance needs it.
[poller] 74,999 requests left in the data plan's monthly allowance until 2027-01-31 00:00 UTC. To make them last: each sport's odds about every 3 minutes and player props about every 10 minutes.
```

**One request at a time.** The site never sends a request before the answer to the one before
has arrived, and paced requests leave at least 0.8 times the average spacing apart (2.25 s at
the fastest pace with 8 sports and player props; the checks for player props and for a used-up
allowance, below, are the only requests outside that spacing, with one more: a request the
data service refused because another request on the same data key was in flight is asked again
once, a second later, if the monthly allowance allows it then (never with the request kept
back; when the allowance sets the pace, after the spacing it needs). So there is no burst, not
at a start and not
after a slow spell: a start sends one request, and its answer sets the pace. With 8 sports and
player props, and a data service that took 14 s to answer for 3 minutes before answering
quickly again, the busiest 2 s held 1 request, the busiest 5 s 3, and the busiest minute 22.

**If the allowance runs out anyway** (another program spent it, or the plan changed), the site
logs one line saying so and when the month starts again, `/healthz` says
`"paused": "monthly_allowance_used"`, every board says "Prices are paused. This site has used
its data allowance for the month.", and the site asks again once every 15 minutes (a refused
request spends nothing). An answer that says there are enough requests left to plan with ends
that pause; so does any answer that gets through once the month has started again. A refusal
does not end it, even after the date by this server's clock, and an answer without the count
does not end it before then. The same pause, with the same notice, starts when what is left
cannot pay for one more request (beyond the one kept back and what other programs on the key
are expected to spend) and the month has more than an hour to go. The site then sends nothing
at all until the month starts again, since each check would spend one of the requests left:
after a move to a bigger plan, restart the site. The site asks 30 seconds after the date the
data service gave for the new month; if the data service's clock is behind and it still says
the month is used up, the site asks every 30 seconds for up to 5 minutes, then every 15
minutes. So with this server's clock more than 5 minutes fast, the boards can stay paused up
to 15 minutes into the new month, and with it more than 30 seconds fast, the first request of
the new month can reach the data service before its month starts and spend the request kept
back. A date that keeps moving does not make the site ask more often: once at it, then every
15 minutes. A check that fails
(the data service briefly unavailable) is tried again when the data service says, or in 30
seconds, then less and less often. If the data service answers
"too many requests" for the minute, the site pauses every request for as long as it is asked
to (up to an hour), longer each time it happens again, then carries on. If it is briefly
unavailable and says when to try again, that sport waits that long and carries on; nothing is
paused for the month.

**"Not updating."** A board says prices are not updating when they are older than 2.5 times
the interval they are fetched at, and never before they are 3 minutes old (the interval is the
current one, or the one they were fetched at if that was longer; with no fetch left this
month, 3 minutes); or when the feed itself says it is stale or is more than 3 minutes behind;
or while requests are paused. The age of the odds is the one the feed gives for its own board,
plus the time a cache held the answer (its `Age` header). Each answer's `Date` header says when
the data service sent it, by its own clock (plus `Age`). An answer sent more than 3 minutes
after its feed's own time (a recorded answer replayed, or a stuck feed) is as old as that gap.
The player props feed gives no age of its own, so its time is compared with that `Date` the
same way. All of this is measured on the data service's clocks, so this server's clock being
off changes nothing. Without a usable `Date` (none, not an HTTP date, or more than 32 days
from this server's clock), the time the answer arrived stands in for it, and then a server
clock more than 3 minutes fast makes the boards say "not updating". A replayer that sends the
first `Date` again with no `Age`, or forges both the `Date` and the feed's times, is not
caught: to this site it looks like a fresh answer to a server whose clock is fast. The last
prices stay listed under that notice until they are an hour older than the age that made them
late, and then the board says they are too old to show.

## Restyle it

Everything visual is in `public/site.css`. Start with the variables at the top:

```css
:root {
  --bg: #fbfaf7;          /* the page */
  --band: #f1efe9;        /* table heads */
  --ink: #17191c;         /* text */
  --muted: #595e65;       /* labels, book names, times */
  --line: #dfdcd4;        /* hairlines between rows */
  --rule: #17191c;        /* the heavy rule on top of a table */
  --accent: #0b6e4f;      /* the one colour (the ACCENT setting replaces it) */
  --accent-tint: #e0eee6; /* behind a best price */
  --text: Figtree, ...;   /* words */
  --mono: 'DM Mono', ...; /* numbers */
  --page: 75rem;          /* widest the content gets */
}
```

`public/dark.css` holds the same names with the dark values. Change both when you change a
colour. If you change `--bg`, change the two page colours at the top of `src/theme.js` to
match (a test tells you if they differ), and run `npm test`: it also checks that text,
labels and the accent keep AA contrast in both themes.

### Looks

`LOOK` puts a finished design on the site. The page is black, your `SITE_NAME` stands large at the
top of the home page, and every game is a card that runs from one team's colour to the other's. The
boards, addresses and data stay the same. Without `LOOK`, nothing changes.

| `LOOK` | The top of the home page |
|---|---|
| `halfcourt` | two phones with your site on them: the next three games, and those of your next sport (or player props) |
| `sundown` | a phone with three player props |
| `matchday` | the next three games in a row under the name |
| `blue-line` | three player props on a drawing of the ice |
| `blacktop` | the board itself, right under the name |
| `ninth-inning` | the next three games on a drawing of a baseball field; with no games, the field alone |

- The cards at the top follow the boards' rules: only prices that are updating, only games that have
  not started. Once player props need a log-in, a visitor who has not logged in gets moneylines there;
  once they need payment, everyone does, paying members too. With nothing to show there are none.
- On a small screen the phones are left out, and the games there too: the board is right under them.
- The team colours are in `src/teams.js`: the NBA, NHL, MLB and NFL, and the larger soccer clubs. A team
  that is not listed (every college team) gets a quiet grey, never another team's colour. To add one, put
  its name, as the odds feed writes it, under its colour.
- A look has one theme of its own, so `THEME` is not used. `ACCENT` still is: the buttons and
  the best prices in the comparison tables take it. The cards keep their own colours.
- With one sport in `SPORTS`, the header lists its two boards in place of the sport.
- `LOOK=blacktop npm run demo` shows one with sample data.

To add a look: add a line to `LOOKS` in `src/looks.js`, and put `<key>.css` in `public/looks/` (copy
the look nearest to yours), with a drawing `<key>.svg` if it has one. A visitor is only ever sent the
files of the look in use. `npm test` checks the colours of every look and every team for contrast.

### Fonts

The fonts are in `public/fonts` (Figtree for words, DM Mono for numbers, both under the SIL
Open Font License, whose text is beside them). To use other fonts, put the files there and
change the three `@font-face` blocks and the two `--text` / `--mono` variables. Nothing is
loaded from another site, and the site's security header does not allow it; keep fonts local.

The best price is marked three ways on purpose: a heavier number, a quiet tint, and the word
"best". Keep at least the word if you change the rest, so the mark does not depend on colour.

## Change what it shows

| To change | Look in |
|---|---|
| Which price counts as "best" | `src/best.js` |
| Wording, columns, how many games or lines a page shows | `src/pages/board.js`, `game.js`, `props.js` |
| The header, the footer, the `<head>` | `src/pages/layout.js` |
| Names of prop categories and their order | the list at the top of `src/pages/props.js` |
| How often it asks for data, what happens on errors | `src/poller.js`, `src/pace.js` |
| What is kept from the feed | `src/normalize.js` |

Pages are written with the `` html`...` `` tag from `src/html.js`. Anything you put in
`${...}` is escaped for you, so a team name or a setting can never turn into markup. Keep
using it for everything that reaches a page.

### Add a page

1. Create `src/pages/about.js`:

   ```js
   import { html } from '../html.js';
   import { layout } from './layout.js';

   export function aboutPage(site) {
     const main = html`<div class="head"><h1>About ${site.config.siteName}</h1></div>
   <p>Who runs this site and how to reach us.</p>`;
     return layout(site, { title: 'About', description: 'About this site.', path: '/about', sport: null, view: 'odds', main });
   }
   ```

2. In `src/site.js`, import it and add one line at the top of `route()`:

   ```js
   if (pathname === '/about') return aboutPage(site);
   ```

3. Link to it, for example in the footer in `src/pages/layout.js`: `<a href="/about">About</a>`.
   To list it in the sitemap, add `'/about'` to `paths` in `sitemap()` in `src/site.js`, and
   add the same address to the list the sitemap test expects (`healthz, robots.txt and the
   sitemap` in `test/site.test.js`), or that test fails.

A page can read the latest data from `site.cache[sport].odds.data` and
`site.cache[sport].props.data` (their shapes are described at the top of `src/normalize.js`).
It must not ask the data service for anything itself: only the poller does.

## What you may do with the data

The Owls data add-on lets you show Owls Insight data to the visitors of your own site (Owlets
Terms A9b). It does not let you hand the data on: no public JSON or CSV of the odds or props,
no API of it, no download, no feed for other sites or bots to read. That is why this site
serves pages only, has no data endpoint, and limits how fast one address can load pages. Keep
it that way in what you add. The right to show the data comes with the add-on, which is also
why this site reads only the server's data service and has no setting for an API key. The
full terms are at https://owlets.app/terms.

The footer carries the line "Odds data by Owls Insight", linked to https://owlsinsight.com.
It is there by default, and we ask you to keep it. Restyle it as you like.

The other footer line, "21+. Odds are shown for information. Nothing on this site places a
bet.", is there for your visitors and for you. What a site about betting must say depends on
where you and your visitors are. That part is yours to check.

## Good to know

- **What "best" means.** Moneyline and props: the highest price on a side. Spread and total:
  books do not all offer the same line, so the site takes the line most books offer and marks
  the highest price at that line. Books on another line are shown and not marked. Props are
  compared only on the same line. "20+" is the same bet as "over 19.5", so they share a row;
  it is kept apart from "over 20" (they differ when the player lands exactly on 20). A price
  only one book offers is shown without the mark.
- **Games that have started are not compared.** Once a game is live or its start time has
  passed, its prices are listed with no "best" mark and no common line, and the page says why:
  some books keep showing their prices from before the start.
- **Old prices are left out.** If a book has not confirmed its prices for a game in the last 3
  minutes (by the feed's clock; when the feed gives none, by the answer's `Date`, or without
  one the time it arrived), the site leaves that book out of the game and says so on the game
  page. An answer sent more than 3 minutes after its feed's own time is shown as not updating.
- **`/healthz`** answers 200 with how old each sport's data is, how often it is fetched, and
  why requests are paused, if they are. It is the only JSON the site serves, and it holds no
  prices.
- **The request limit** counts pages per visitor address (40 a minute by default; a page that
  refreshes itself uses 4). Over it, the answer is 429 with `Retry-After`.
- **Memory.** The site keeps one answer per sport and kind, and caps what it keeps from each
  (2,000 games, 40 books a game, 15,000 book rows or player prices), three times the largest
  real answers or more. Even with every answer of eight sports at those caps, fetched at the
  fastest settings, it peaked at 680 MiB, inside the smallest server's 1 GB.
- **Stopping.** On `SIGTERM` it finishes the requests in flight and exits.

## Licence

The code is under the MIT licence (`LICENSE`). The fonts are under the SIL Open Font License.
The data comes with the Owls data add-on, under the Owlets Terms, as described above.
