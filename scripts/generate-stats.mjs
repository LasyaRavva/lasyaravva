import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const username = process.env.GITHUB_USERNAME || 'LasyaRavva';
const token = process.env.GITHUB_TOKEN || '';

const PALETTE = ['#E06A43', '#7BB09A', '#DFB976', '#C9896B', '#8FA89B', '#B8AEA2'];

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeStreaks(days) {
  let longest = 0;
  let running = 0;
  for (const d of days) {
    if (d.contributionCount > 0) {
      running += 1;
      if (running > longest) longest = running;
    } else {
      running = 0;
    }
  }
  let current = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    if (days[i].contributionCount > 0) {
      current += 1;
    } else if (i === days.length - 1) {
      // Allow today having 0 contributions yet if yesterday had activity
      continue;
    } else {
      break;
    }
  }
  return { current, longest };
}

async function fetchGraphQLStats() {
  if (!token) return null;
  const query = `
    query($login: String!) {
      user(login: $login) {
        followers { totalCount }
        repositories(first: 100, ownerAffiliations: OWNER, isFork: false, privacy: PUBLIC) {
          totalCount
          nodes {
            stargazerCount
            languages(first: 8, orderBy: { field: SIZE, direction: DESC }) {
              edges {
                size
                node { name }
              }
            }
          }
        }
        contributionsCollection {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
          restrictedContributionsCount
          contributionCalendar {
            totalContributions
            weeks {
              contributionDays {
                contributionCount
                date
              }
            }
          }
        }
      }
    }
  `;

  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'LasyaRavva-Profile-Stats',
    },
    body: JSON.stringify({ query, variables: { login: username } }),
  });

  if (!res.ok) return null;
  const json = await res.json();
  const user = json?.data?.user;
  if (!user) return null;

  const langMap = new Map();
  let stars = 0;
  for (const repo of user.repositories?.nodes || []) {
    stars += repo.stargazerCount || 0;
    for (const edge of repo.languages?.edges || []) {
      const name = edge?.node?.name;
      if (!name) continue;
      langMap.set(name, (langMap.get(name) || 0) + (edge.size || 0));
    }
  }

  const weeks = user.contributionsCollection?.contributionCalendar?.weeks || [];
  const days = weeks.flatMap((w) => w.contributionDays || []);
  const { current, longest } = computeStreaks(days);

  return {
    publicRepos: user.repositories?.totalCount || 0,
    followers: user.followers?.totalCount || 0,
    stars,
    commits: user.contributionsCollection?.totalCommitContributions || 0,
    prs: user.contributionsCollection?.totalPullRequestContributions || 0,
    issues: user.contributionsCollection?.totalIssueContributions || 0,
    totalContributions:
      user.contributionsCollection?.contributionCalendar?.totalContributions || 0,
    currentStreak: current,
    longestStreak: longest,
    weeks: weeks.slice(-26),
    languages: [...langMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5),
  };
}

async function fetchRestFallback() {
  const headers = {
    'User-Agent': 'LasyaRavva-Profile-Stats',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  const [userRes, reposRes] = await Promise.all([
    fetch(`https://api.github.com/users/${username}`, { headers }),
    fetch(`https://api.github.com/users/${username}/repos?per_page=100&type=owner`, {
      headers,
    }),
  ]);

  if (!userRes.ok || !reposRes.ok) {
    throw new Error(`GitHub REST API failed (${userRes.status}/${reposRes.status})`);
  }

  const user = await userRes.json();
  const repos = (await reposRes.json()).filter((r) => !r.fork);
  const langCounts = new Map();
  let stars = 0;

  for (const repo of repos) {
    stars += repo.stargazers_count || 0;
    if (repo.language) {
      langCounts.set(repo.language, (langCounts.get(repo.language) || 0) + 1);
    }
  }

  return {
    publicRepos: user.public_repos ?? repos.length,
    followers: user.followers ?? 0,
    stars,
    commits: null,
    prs: null,
    issues: null,
    totalContributions: null,
    currentStreak: null,
    longestStreak: null,
    weeks: [],
    languages: [...langCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5),
  };
}

function heatColor(count) {
  if (count <= 0) return '#1E1A16';
  if (count <= 2) return '#663829';
  if (count <= 5) return '#A34E32';
  if (count <= 9) return '#E06A43';
  return '#DFB976';
}

function renderSvg(stats) {
  const totalLangSize = stats.languages.reduce((acc, [, v]) => acc + v, 0) || 1;
  const langRows = stats.languages.length
    ? stats.languages
    : [
        ['JavaScript', 45],
        ['TypeScript', 25],
        ['CSS', 15],
        ['HTML', 10],
        ['Java', 5],
      ];

  let barX = 0;
  const barWidth = 486;
  const barSegments = langRows
    .map(([name, val], i) => {
      const w = (val / totalLangSize) * barWidth;
      const seg = `<rect x="${barX.toFixed(1)}" y="0" width="${Math.max(w, 2).toFixed(1)}" height="12" fill="${PALETTE[i % PALETTE.length]}" />`;
      barX += w;
      return seg;
    })
    .join('\n      ');

  const langLegend = langRows
    .map(([name, val], i) => {
      const pct = ((val / totalLangSize) * 100).toFixed(1);
      const y = 38 + i * 32;
      const color = PALETTE[i % PALETTE.length];
      return `
      <circle cx="8" cy="${y - 4}" r="5" fill="${color}" />
      <text x="24" y="${y}" fill="#F2ECE1" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13.5" font-weight="600">${escapeXml(name)}</text>
      <text x="486" y="${y}" text-anchor="end" fill="#A89E91" font-family="ui-monospace, monospace" font-size="12.5">${pct}%</text>`;
    })
    .join('');

  const metricRows = [
    ['Total Contributions (1Y)', stats.totalContributions ?? 'Synced via Actions'],
    ['Commits (1Y)', stats.commits ?? '—'],
    ['Pull Requests (1Y)', stats.prs ?? '—'],
    ['Public Repositories', stats.publicRepos],
    ['Stars Earned', stats.stars],
  ];

  const leftMetrics = metricRows
    .map(([label, val], idx) => {
      const y = 96 + idx * 34;
      return `
      <text x="74" y="${y}" fill="#B8AEA2" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="13.5">${escapeXml(label)}</text>
      <text x="536" y="${y}" text-anchor="end" fill="#F2ECE1" font-family="ui-monospace, monospace" font-size="14" font-weight="700">${escapeXml(val)}</text>`;
    })
    .join('');

  const streakText =
    stats.currentStreak !== null
      ? `Current Streak: ${stats.currentStreak}d  ·  Longest: ${stats.longestStreak}d`
      : 'Synced automatically every 12h via GitHub Actions';

  const weeks = stats.weeks.length ? stats.weeks : [];
  const heatmapCells = weeks
    .map((week, wi) =>
      (week.contributionDays || [])
        .map((day, di) => {
          const x = wi * 19;
          const y = di * 11;
          return `<rect x="${x}" y="${y}" width="13" height="8" rx="2" fill="${heatColor(day.contributionCount)}" />`;
        })
        .join('')
    )
    .join('');

  const updatedDate = new Date().toISOString().slice(0, 10);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 410" width="1200" height="410" role="img" aria-label="GitHub Activity and Analytics for ${escapeXml(username)}">
  <defs>
    <linearGradient id="stBg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0C0B0A" />
      <stop offset="100%" stop-color="#15120F" />
    </linearGradient>
    <clipPath id="langBarClip">
      <rect x="0" y="0" width="486" height="12" rx="6" />
    </clipPath>
  </defs>

  <rect width="1200" height="410" rx="20" fill="url(#stBg)" />
  <rect x="1" y="1" width="1198" height="408" rx="19" fill="none" stroke="#F2ECE1" stroke-opacity="0.12" stroke-width="1.5" />

  <!-- Header -->
  <text x="48" y="42" fill="#F2ECE1" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="20" font-weight="700">
    GitHub Activity &amp; Analytics
  </text>
  <text x="1152" y="41" text-anchor="end" fill="#7BB09A" font-family="ui-monospace, monospace" font-size="11.5">
    LIVE SYNC · @${escapeXml(username)} · ${updatedDate}
  </text>
  <line x1="48" y1="58" x2="1152" y2="58" stroke="#F2ECE1" stroke-opacity="0.08" />

  <!-- Left Card: Stats -->
  <rect x="48" y="74" width="530" height="202" rx="14" fill="#171411" stroke="#E06A43" stroke-opacity="0.38" />
  ${leftMetrics}
  <line x1="74" y1="246" x2="536" y2="246" stroke="#F2ECE1" stroke-opacity="0.08" />
  <text x="74" y="266" fill="#DFB976" font-family="ui-monospace, monospace" font-size="11.5">${escapeXml(streakText)}</text>

  <!-- Right Card: Languages -->
  <rect x="602" y="74" width="550" height="202" rx="14" fill="#171411" stroke="#7BB09A" stroke-opacity="0.38" />
  <text x="634" y="102" fill="#7BB09A" font-family="ui-monospace, monospace" font-size="12" font-weight="700" letter-spacing="1.2">MOST USED LANGUAGES</text>
  <g transform="translate(634, 114)">
    <g clip-path="url(#langBarClip)">
      ${barSegments}
    </g>
    ${langLegend}
  </g>

  <!-- Bottom Strip: 26-Week Contribution Heatmap -->
  <rect x="48" y="292" width="1104" height="98" rx="14" fill="#171411" stroke="#F2ECE1" stroke-opacity="0.14" />
  <text x="74" y="328" fill="#A89E91" font-family="ui-monospace, monospace" font-size="12" font-weight="700" letter-spacing="1.2">
    CONTRIBUTION CADENCE (LAST 26 WEEKS)
  </text>
  <text x="74" y="354" fill="#8C8276" font-family="ui-monospace, monospace" font-size="11">Less</text>
  <rect x="112" y="345" width="11" height="8" rx="2" fill="#1E1A16" />
  <rect x="127" y="345" width="11" height="8" rx="2" fill="#663829" />
  <rect x="142" y="345" width="11" height="8" rx="2" fill="#A34E32" />
  <rect x="157" y="345" width="11" height="8" rx="2" fill="#E06A43" />
  <rect x="172" y="345" width="11" height="8" rx="2" fill="#DFB976" />
  <text x="190" y="354" fill="#8C8276" font-family="ui-monospace, monospace" font-size="11">More</text>
  <g transform="translate(626, 304)">
    ${heatmapCells || '<text x="0" y="42" fill="#8C8276" font-family="ui-monospace, monospace" font-size="12">Syncing contribution grid on first GitHub Actions run...</text>'}
  </g>
</svg>
`;
}

async function main() {
  const stats = (await fetchGraphQLStats()) || (await fetchRestFallback());
  const svg = renderSvg(stats);
  const outPath = resolve('assets/github-stats.svg');
  writeFileSync(outPath, svg, 'utf8');
  console.log(`Generated ${outPath} for @${username}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
