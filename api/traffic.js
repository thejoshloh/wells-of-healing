// GET /api/traffic?key=…[&month=YYYY-MM] → visitor numbers for one calendar month (default: last month), as JSON.
// Read by the monthly report email. Numbers come from Vercel Web Analytics. Not linked anywhere on the site.
const TEAM = 'team_iMnRsdpIxuMaiUxAUvGckLgJ', PROJECT = 'prj_cluURVVbrDbJyssU88PoiqIzr2Y6';
const OFFSET = 7; // BC is on UTC-7 all year
const METRIC = 'vercel.analytics_pageview.count';

async function query(body) {
  const r = await fetch(`https://api.vercel.com/v2/observability/query?teamId=${TEAM}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.VERCEL_STATS_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ metric: METRIC, scope: { type: 'project', ownerId: TEAM, projectIds: [PROJECT] }, ...body }),
  });
  if (!r.ok) throw new Error(`analytics ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}
const val = (row) => { for (const k in row) if (k.startsWith('vercel_analytics')) return row[k] || 0; return 0; };
const monthStart = (y, m) => new Date(Date.UTC(y, m, 1, OFFSET)); // m is 0-based and may overflow
const range = (y, m) => ({ startTime: monthStart(y, m).toISOString(), endTime: monthStart(y, m + 1).toISOString() });

async function totals(y, m) {
  const [views, visitors] = await Promise.all([
    query({ ...range(y, m), aggregation: 'sum', granularity: { days: 1 } }),
    query({ ...range(y, m), aggregation: 'unique/visitor_id', granularity: { days: 1 } }),
  ]);
  return { views: val(views.summary?.[0]), visitors: val(visitors.summary?.[0]) };
}
async function breakdown(y, m, dim) {
  const d = await query({ ...range(y, m), aggregation: 'unique/visitor_id', granularity: { days: 1 }, groupBy: [dim], limit: 12 });
  return (d.summary || []).map((r) => ({ name: r[dim] || '', visitors: val(r) })).filter((r) => r.visitors).sort((a, b) => b.visitors - a.visitors);
}

export default async function handler(req, res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('Cache-Control', 'no-store');
  if (!process.env.STATS_KEY || req.query.key !== process.env.STATS_KEY) return res.status(404).send('Not found');
  if (req.query.diag === '1') { // which Vercel resources the token can reach (statuses only)
    const h = { Authorization: `Bearer ${process.env.VERCEL_STATS_TOKEN}` }, out = {};
    for (const [k, u] of [['user', '/v2/user'], ['team', `/v2/teams/${TEAM}`], ['project', `/v9/projects/${PROJECT}?teamId=${TEAM}`], ['schema', `/v2/observability/schema/${METRIC}?teamId=${TEAM}`]]) {
      const r = await fetch('https://api.vercel.com' + u, { headers: h }); out[k] = r.status; if (!r.ok) out[k + '_msg'] = (await r.text()).slice(0, 160);
    }
    return res.status(200).json(out);
  }
  try {
    const now = new Date(Date.now() - OFFSET * 3600e3);
    let y = now.getUTCFullYear(), m = now.getUTCMonth() - 1;
    const asked = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
    if (asked) { y = +asked[1]; m = +asked[2] - 1; }
    const label = (yy, mm) => new Date(Date.UTC(yy, mm, 15)).toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' });

    // hourly views, shifted to local time, for the day-by-day and day-of-week picture
    const hourly = await query({ ...range(y, m), aggregation: 'sum', granularity: { hours: 1 } });
    const days = {}, weekdays = [0, 0, 0, 0, 0, 0, 0], hours = Array(24).fill(0);
    for (const row of hourly.data || []) {
      const v = val(row); if (!v) continue;
      const t = new Date(new Date(row.timestamp).getTime() - OFFSET * 3600e3);
      const key = t.toISOString().slice(0, 10);
      days[key] = (days[key] || 0) + v; weekdays[t.getUTCDay()] += v; hours[t.getUTCHours()] += v;
    }
    const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const trend = [];
    for (let i = 5; i >= 0; i--) trend.push((async () => ({ month: label(y, m - i), ...(await totals(y, m - i)) }))());
    const [months, sources, devices, countries] = await Promise.all([
      Promise.all(trend), breakdown(y, m, 'referrer_hostname'), breakdown(y, m, 'device_type'), breakdown(y, m, 'country'),
    ]);
    const cur = months[months.length - 1], prev = months[months.length - 2];
    res.status(200).json({
      site: 'www.wellsofhealing.com', month: label(y, m), timezone: 'Pacific (UTC-7)',
      visitors: cur.visitors, pageViews: cur.views,
      previousMonth: { month: prev.month, visitors: prev.visitors, pageViews: prev.views },
      lastSixMonths: months,
      viewsByDayOfWeek: names.map((n, i) => ({ day: n, views: weekdays[i] })),
      viewsByHour: hours.map((v, h) => ({ hour: h, views: v })).filter((x) => x.views),
      busiestDays: Object.entries(days).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([date, views]) => ({ date, weekday: names[new Date(date + 'T12:00:00Z').getUTCDay()], views })),
      daysWithVisits: Object.keys(days).length,
      sources: sources.map((s) => ({ source: s.name || 'Direct (typed the address, QR code, text message or app link)', visitors: s.visitors })),
      devices: devices.map((d) => ({ device: d.name, visitors: d.visitors })),
      countries: countries.map((c) => ({ country: c.name, visitors: c.visitors })),
      notes: 'Visitors are unique people for the month. Page views count every load. The site is one page, so there is no per-page breakdown.',
    });
  } catch (e) { console.error('traffic', e); res.status(500).json({ error: 'Could not read the analytics' }); }
}
