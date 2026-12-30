import { BASE_CSS, escapeHtml, headTags, siteFooter, tabBar } from "./site-layout.mjs";

const LEGAL_CSS = `.doc{flex:1;width:100%;max-width:760px;margin:0 auto;padding:clamp(36px,7vh,72px) clamp(8px,3vw,32px) 40px;min-width:0}
.doc h1{font-size:clamp(34px,5.2vw,52px);font-weight:600;line-height:1.02;letter-spacing:-.04em}
.doc .lede{margin-top:14px;color:var(--soft);text-wrap:pretty}
.doc h2{font-size:20px;font-weight:600;letter-spacing:-.02em;margin:44px 0 12px}
.doc p,.doc li{color:var(--soft);text-wrap:pretty}
.doc p+p,.doc ul+p,.doc p+ul{margin-top:12px}
.doc ul{padding-left:20px;display:grid;gap:8px}
.doc strong{color:var(--text);font-weight:600}
.doc a{color:var(--text);text-underline-offset:3px}
.doc .updated{margin-top:44px;font-size:13px;color:var(--mute)}`;

function legalPage({ path, title, description, iconVersion, script, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
${headTags({ title: `${title} - tty`, description, iconVersion })}
<meta property="og:title" content="${escapeHtml(title)} - tty">
<meta property="og:description" content="${escapeHtml(description)}">
<style>${BASE_CSS}
${LEGAL_CSS}</style>
</head>
<body>
<div class="page">
<main class="intro">
${tabBar(path)}
<article class="doc">
${body}
</article>
${siteFooter()}
</main>
</div>
<script type="module" src="${script}"></script>
</body>
</html>
`;
}

const RULES = `<h1>Rules</h1>
<p class="lede">tty is a Hack Club YSWS (You Ship, We Ship). Build a terminal app, ship it, and get prizes for the hours a reviewer approves. These are the rules, kept short.</p>

<h2>Who can take part</h2>
<p>Teens 18 and under, as in the YSWS guidelines. You need a Hack Club account with a linked Slack ID, and a verified identity on Hack Club Auth to ship. tty checks your age against the birthday on your Hack Club account.</p>

<h2>What to build</h2>
<p>A terminal app: a TUI or a CLI that you wrote. It has to be your own work. Not allowed: school assignments, tutorial copies, paid Hack Club work, hours also counted for another event, and block coding.</p>

<h2>What counts as shipped</h2>
<ul>
<li><strong>Code:</strong> the full source in a public repo on GitHub, GitLab or Codeberg, with real commit history, an open-source licence and a README you wrote (at least 200 bytes) that explains how to install and run it. Shipping is refused until the repo has all three.</li>
<li><strong>Demo:</strong> a playable link is required to ship. It has to be something anyone can run without building it: a package (npm, PyPI, crates.io, Homebrew), a release binary or a web page. A repo that only has source does not count, and neither does a video.</li>
<li><strong>Screenshot:</strong> an https link to a still image of the app running. No GIFs or video.</li>
<li><strong>Description:</strong> what it does, accurately.</li>
</ul>

<h2>Hackatime</h2>
<p>Time is tracked with Hackatime. Connect your account on the projects page and pick the Hackatime projects that belong to the app. They have to be yours and match the repo. Time before the program start date does not count, and scripted or faked heartbeats are fraud.</p>

<h2>AI use</h2>
<p>Using AI is allowed, but you have to say so when you add the project, and how you used it. Time spent with AI coding counts at one third at most, and one-prompt output is not your work. Time on art and assets counts at 30% of the approved hours at most.</p>

<h2>Review</h2>
<p>Shipping sends the project to a reviewer, and it is locked while it is in review.</p>
<ul>
<li><strong>T1</strong> checks that the project works, that the repo, demo and screenshot are in order, that you are eligible and that it is not a duplicate.</li>
<li><strong>T2</strong>, a different reviewer, checks your Hackatime time against the work and sets the approved hours. Approved hours can be lower than what you tracked, and you get a reason when they are.</li>
</ul>
<p>The project page shows your place in the queue and an estimate of the wait, worked out from how quickly reviewers have been getting through projects lately. It is an estimate, not a promise, and waits are longer when many projects are in review. Projects with at least 10 Hackatime hours when you ship them go to the front of the queue. That is automatic, it is not for sale, and it does not change the outcome of the review.</p>
<p>A reviewer can approve it, ask for changes (you fix it and ship again) or reject it. A rejected project cannot be shipped again. The reviewer's note shows on your projects page and in <code>hc projects</code>.</p>

<h2>Updates to approved projects</h2>
<p>An approved project is locked. New work on it is reviewed as an update, and only the new hours count. You need at least 2 new tracked hours to ship an update, and hours that were already approved are never counted twice.</p>

<h2>Challenges</h2>
<p>From time to time tty runs a challenge, a limited-time event such as a launch week. Pick a running challenge on the project form and ship before it ends. When the project is approved, the hours you tracked during the challenge earn more shells each, as set by the challenge, even if the review happens after it ends. Approved hours always stay the real hours.</p>

<h2>Shells and the shop</h2>
<p>Every approved hour earns 5 shells. The rate in force when you ship a project is locked in for that project. When you ship an update, the rate in force at that moment applies to the new hours. Prizes are priced in shells. Prizes are priced for your region, taken from the country on your Hack Club account, and some are not available everywhere. Physical prizes can only be ordered once your region is known and your account details are complete. Orders take shells right away and stay pending until Hack Club sends them out. You can cancel a pending order to get the shells back, unless it is already being fulfilled. Prizes are not exchangeable for cash. If a reviewer later reverts an approval, those shells are taken back.</p>

<h2>Referrals</h2>
<p>Share your referral link. Someone who signs in to tty for the first time through it is a <strong>passive</strong> referral, and becomes <strong>active</strong> once they have 2 hours of approved projects. Referring yourself or an account you control does not count. When referral rewards are on, a passive referral earns its reward only once that person has a verified Hack Club identity.</p>

<h2>Fraud and bans</h2>
<p>Fake Hackatime data, plagiarism, manufactured commit history, duplicate accounts and anything else meant to fool a review are fraud. Fraudulent projects are rejected, and the account can lose its shells and orders and be banned from tty. Hack Club may also pass it on to its own review team. If you think a decision is wrong, ask in #tty on the Hack Club Slack.</p>

<p class="updated">These rules can change. Read the <a href="https://hackclub.gitbook.io/ysws-project-submission-guidelines/BLBRN8LIfoCZhFV6oMNR">YSWS project submission guidelines</a> too, they apply as well. See also the <a href="/privacy">privacy page</a>.</p>`;

const PRIVACY = `<h1>Privacy</h1>
<p class="lede">What tty collects about you, why, and who can see it.</p>

<h2>What we collect</h2>
<p>When you log in, Hack Club Auth sends tty your <strong>name, legal first and last name (if you have set one), email, phone number, home address, birthday, verification status and YSWS eligibility</strong>, along with your Slack ID. tty also stores what you add yourself: your projects (name, description, links, screenshot, AI declaration), your orders, your referrals and the Hackatime projects you pick. Staff actions on your account (a review decision, an order update, a shell adjustment, a ban) are written to an audit log with your Slack ID. The chat is not stored by tty, except that it can be mirrored to #tty on Slack when that is switched on. Approved projects are shown in a public gallery with the project name, description, links, screenshot and your Slack display name. You can hide a project from the gallery, or show it again, at any time from its card on your projects page, and the change shows in the gallery within a few minutes.</p>

<h2>Why</h2>
<ul>
<li>To ship prizes to you: name, address and phone.</li>
<li>To check you are eligible: birthday and verification status.</li>
<li>To record approved projects in the Unified YSWS database, Hack Club's shared record of YSWS projects. That record includes your name, email, birthday and address, and goes to Hack Club through Airtable.</li>
<li>To email you about tty: your name, email, Slack ID and signup date go to the tty mailing list, through Airtable and Loops, the service Hack Club sends email with. Every email has an unsubscribe link.</li>
</ul>

<h2>Where it is stored</h2>
<p>In tty's Postgres database. Your Hack Club Auth details and your Hackatime token are encrypted before they are stored, with keys that are kept outside the database. The session cookie is signed and httpOnly, and tty sets a few other cookies only for logging in, which includes where you came from (see Analytics), for connecting Hackatime (both last at most 10 minutes) and for following a referral link (30 days). Hack Club Auth details are refreshed when you log in, and tty asks you to log in again if they are more than 30 days old.</p>

<h2>Who can see it</h2>
<p>Only tty admins and the reviewers who handle your projects, and only what they need for review and shipping. Inside tty, your legal name, phone number and address are shown only to admins, to ship your prizes. Other users never see your personal details. They do see your Slack display name (or "Hack Clubber" if you have none): the chat shows it with a random id, never your Slack ID, and the gallery shows it next to your approved projects. If you signed up through someone's referral link, that person sees your display name, when you joined and whether you became an active referral, and when a referral reward depends on Hack Club verification they can tell that you verified.</p>

<h2>Hackatime</h2>
<p>When you connect Hackatime, tty stores an encrypted token that lets it read your Hackatime projects and the hours on them for review. Ask for deletion below and the token is removed with the rest of your data.</p>

<h2>Slack</h2>
<p>tty invites you to #tty when you log in, and a bot sends you a direct message when a reviewer decides on one of your projects, an order changes status or you earn a referral reward. Approved projects can be announced in #tty with a mention of you, the project name, a short description and its links. Slack and Airtable process this data for tty. To show your Slack display name and profile picture, tty looks up your Slack ID on <a href="https://cachet.dunkirk.sh">Cachet</a>, a public Slack profile service, and tty reads the public repo details (licence, README, latest commit) from GitHub, GitLab or Codeberg when you ship.</p>

<h2>Analytics</h2>
<p>tty counts visits with its own small first-party counter, with no cookies and no third-party trackers. It records the page, the site you came from, whether you are on a phone or a computer, the country when the host provides one, whether you are logged in, and the names of a few actions such as starting a login or running a terminal command (the command name only, never what you typed after it). To count unique visitors it keeps a one-way hash of your IP address and browser that changes every day, so it cannot follow you from one day to the next. Your IP address and browser details are never stored. Opening a referral link is counted too, without the code. Raw rows are deleted after 30 days and only daily totals remain, which are kept for 2 years. If your browser sends Do Not Track or Global Privacy Control, nothing is sent.</p>
<p>When you sign up, tty keeps where that visit came from with your account: the utm_source, utm_medium and utm_campaign words in the link you followed, the name of the site that linked to tty (never the full address), and whether you used a referral code. Until you log in, the first two stay in your browser tab and are gone when you close it. While you log in they travel in a cookie that lasts at most 10 minutes. This is written once, when your account is created, and is never kept if your browser sends Do Not Track or Global Privacy Control.</p>

<h2>How long we keep it</h2>
<p>Your projects, orders, reviews and the audit log are kept for as long as the program runs, so we can ship your orders and answer questions about reviews. Your Hack Club Auth details are updated each time you log in. The chat is never stored by tty. Where you came from when you signed up stays with your account. Analytics are kept as described above. Records that went to the Unified YSWS database or to Slack are kept by Hack Club and Slack under their own policies.</p>

<h2>Deleting your data</h2>
<p>There is no delete button yet. Ask in #tty on the Hack Club Slack or message the person who runs tty, and an admin will remove your account data from tty's database by hand. We cannot remove records that Hack Club already holds in the Unified YSWS database, but you can ask Hack Club about those too.</p>

<h2>Hack Club</h2>
<p>tty is run on Hack Club's platform and its data practices follow Hack Club's own. Read the <a href="https://hackclub.com/privacy-and-terms#hack-club-privacy-notice">Hack Club privacy notice</a>.</p>

<p class="updated">See also the <a href="/rules">rules</a>.</p>`;

export function renderLegalPages({ iconVersion, script }) {
  return {
    "rules.html": legalPage({ path: "/rules", title: "Rules", description: "Who can take part in tty, what to build, how review works and how shells are earned.", iconVersion, script, body: RULES }),
    "privacy.html": legalPage({ path: "/privacy", title: "Privacy", description: "What tty collects from Hack Club Auth, why, who can see it and how to ask for deletion.", iconVersion, script, body: PRIVACY }),
  };
}
