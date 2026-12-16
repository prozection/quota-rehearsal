export const DAY = 86400;
export const MAX_WORKFLOWS = 30;

const within = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

export function parseCron(value) {
  if (typeof value !== 'string') return null;
  const match = /^(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*$/.exec(value.trim());
  if (!match) return null;
  const minute = Number(match[1]);
  const hour = Number(match[2]);
  return within(minute, 0, 59) && within(hour, 0, 23) ? 3600 * hour + 60 * minute : null;
}

export const wrap = (value, period = DAY) => ((value % period) + period) % period;

export function cronAt(seconds) {
  const local = wrap(seconds);
  return Math.floor(local / 60) % 60 + ' ' + Math.floor(local / 3600) + ' * * *';
}

export function asClock(seconds) {
  const time = wrap(seconds);
  return [Math.floor(time / 3600), Math.floor(time / 60) % 60, time % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

export function validate(state) {
  const errors = [];
  if (!['rolling', 'fixed'].includes(state.mode)) errors.push('Choose a quota window type.');
  if (!within(state.window, 1, 3600)) errors.push('The window must be 1–3,600 seconds.');
  if (state.mode === 'fixed' && within(state.window, 1, 3600) && DAY % state.window !== 0) {
    errors.push('A fixed window must divide 24 hours evenly.');
  }
  if (!within(state.quota, 1, 1_000_000)) errors.push('The quota must be 1–1,000,000 requests.');
  if (!within(state.reserve, 0, state.quota)) errors.push('The reserve must be between zero and the quota.');
  if (!within(state.delay, 0, 1800)) errors.push('The start delay must be 0–1,800 seconds.');
  if (!state.workflows.length || state.workflows.length > MAX_WORKFLOWS) {
    errors.push('Add between 1 and ' + MAX_WORKFLOWS + ' workflows.');
  }
  const elapsedErrors = [];
  for (const [index, job] of state.workflows.entries()) {
    const label = job.name.trim() || 'Workflow ' + (index + 1);
    if (!job.name.trim()) errors.push('Enter a name for ' + label + '.');
    if (!job.baseline.trim() && !job.candidate.trim()) errors.push('Enter at least one cron for ' + label + '.');
    if ([job.baseline, job.candidate].some(x => x.trim() && parseCron(x) === null)) {
      errors.push(label + ' must use one daily UTC schedule, such as 15 9 * * *.');
    }
    if (job.requests !== null && !within(job.requests, 0, 1_000_000)) {
      errors.push(label + ' must have 0–1,000,000 requests.');
    }
    if (job.offset !== null && !within(job.offset, 0, DAY - 1)) {
      elapsedErrors.push(label);
    }
    if (!within(job.shift, 0, 30)) errors.push(label + ' must have a maximum shift of 0–30 minutes.');
  }
  if (elapsedErrors.length) errors.push('Request offsets must be 0–86,399 seconds for ' + elapsedErrors.join(', ') + '.');
  return errors;
}

export function simulate(workflows, state, plan, withDelay = false, moves = {}) {
  const step = state.mode === 'fixed' ? state.window : 1;
  const size = DAY / step;
  const delay = withDelay ? state.delay : 0;
  const events = new Map([[0, 0]]);
  const ranges = [];
  const missing = [];
  const delta = (at, amount) => events.set(at, (events.get(at) ?? 0) + amount);

  for (const job of workflows) {
    const cron = job[plan].trim();
    if (!cron) continue;
    if (job.requests === null || (job.requests > 0 && job.offset === null)) {
      missing.push(job.name);
      continue;
    }
    if (!job.requests) continue;
    const change = Object.hasOwn(moves, job.id) ? moves[job.id] : 0;
    const run = parseCron(cron) + 60 * change;
    const start = run + job.offset;
    // The batch can belong to [windowStart, windowStart + window) at integer-second resolution.
    const low = Math.ceil((start - state.window + 1) / step);
    const high = Math.floor((start + delay) / step);
    const first = wrap(low, size);
    const count = high - low + 1;
    const end = first + count;
    if (count < 1) continue;
    delta(first, job.requests);
    if (end < size) {
      delta(end, -job.requests);
    } else if (end > size) {
      delta(0, job.requests);
      delta(end - size, -job.requests);
    }
    ranges.push({ job, first, count, time: wrap(start) });
  }

  let load = 0;
  let peak = -1;
  let bucket = 0;
  for (const [at, change] of [...events].sort((a, b) => a[0] - b[0])) {
    load += change;
    if (load > peak) {
      peak = load;
      bucket = at;
    }
  }

  return {
    peak, start: bucket * step, end: bucket * step + state.window, missing,
    contributors: ranges
      .filter(range => wrap(bucket - range.first, size) < range.count)
      .map(({ job, time }) => ({ id: job.id, name: job.name, requests: job.requests, time, delay }))
      .sort((a, b) => b.requests - a.requests || a.time - b.time)
  };
}

export function analyze(state) {
  return Object.fromEntries(['baseline', 'candidate'].map(plan => [plan, {
    nominal: simulate(state.workflows, state, plan),
    delayed: simulate(state.workflows, state, plan, true)
  }]));
}

export function suggest(state, initial, maxStates = 4000) {
  const capacity = state.quota - state.reserve;
  if (initial.missing.length) return { status: 'unknown' };
  if (initial.peak <= capacity) return { status: 'within' };

  const jobs = state.workflows.filter(job => job.candidate.trim() && job.requests > 0);
  const individual = jobs.filter(job => job.requests > capacity);
  if (individual.length) return { status: 'individual', jobs: individual.map(job => job.name) };

  const movable = jobs.filter(job => job.shift > 0).length;
  let counter = 0;
  let limited = false;
  let best = null;

  // For a violating window, every feasible continuation must move a contributing job.
  // Search with increasing changed-job count. A fixed move is never reassigned in the same branch.
  for (let depth = 1; depth <= movable; depth++) {
    const visited = new Set();
    function visit(moves, current, remaining, magnitude) {
      if (current.peak <= capacity) {
        if (!best || magnitude < best.magnitude) best = { moves, current, magnitude };
        return;
      }
      if (!remaining || limited || (best && magnitude >= best.magnitude)) return;
      for (const contributor of current.contributors) {
        const job = jobs.find(entry => entry.id === contributor.id);
        if (!job?.shift || Object.hasOwn(moves, job.id)) continue;
        for (let amount = 1; amount <= job.shift; amount++) {
          const cost = magnitude + amount;
          if (best && cost >= best.magnitude) break;
          for (const direction of [1, -1]) {
            const next = { ...moves, [job.id]: direction * amount };
            const key = JSON.stringify(Object.entries(next).sort(([a], [b]) => a.localeCompare(b)));
            if (visited.has(key)) continue;
            visited.add(key);
            if (counter >= maxStates) {
              limited = true;
              return;
            }
            counter++;
            const result = simulate(state.workflows, state, 'candidate', true, next);
            visit(next, result, remaining - 1, cost);
            if (limited) return;
          }
        }
      }
    }

    visit({}, initial, depth, 0);
    if (best || limited) break;
  }
  if (!best) return { status: limited ? 'limited' : 'impossible' };
  return {
    status: 'found', optimal: !limited, peak: best.current.peak,
    edits: jobs.filter(job => Object.hasOwn(best.moves, job.id)).map(job => ({
      id: job.id, name: job.name, old: job.candidate,
      next: cronAt(parseCron(job.candidate) + best.moves[job.id] * 60),
      shift: best.moves[job.id]
    }))
  };
}
