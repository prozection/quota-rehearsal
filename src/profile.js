import { parse } from 'yaml';
import { MAX_WORKFLOWS, cronAt, parseCron } from './model.js';

export const MAX_FILE_SIZE = 200000;

export function newWorkflow(id, name = '') {
  return { id, name, baseline: '', candidate: '', requests: null, offset: null, shift: 0 };
}

export function example() {
  return {
    mode: 'rolling', window: 60, quota: 60, reserve: 0, delay: 45,
    workflows: [
      { id: 'report', name: 'Daily report', baseline: '0 9 * * *', candidate: '0 9 * * *', requests: 40, offset: 310, shift: 0 },
      { id: 'sync', name: 'Data sync', baseline: '6 9 * * *', candidate: '4 9 * * *', requests: 35, offset: 100, shift: 5 }
    ]
  };
}

export function blank() {
  return { ...example(), workflows: [newWorkflow('flow-1')] };
}

export function readWorkflow(filename, source) {
  if (source.length > MAX_FILE_SIZE) throw new Error('The file exceeds the 200 KB limit.');
  let document;
  try {
    document = parse(source, { version: '1.2', maxAliasCount: 0, strict: true, uniqueKeys: true });
  } catch {
    throw new Error('Could not read the YAML. Select a valid GitHub Actions file.');
  }
  const entries = document?.on?.schedule;
  if (!Array.isArray(entries) || entries.length !== 1) {
    throw new Error('Expected exactly one cron under on.schedule.');
  }
  const { cron, timezone } = entries[0] ?? {};
  if (timezone !== undefined && !['UTC', 'Etc/UTC'].includes(timezone)) {
    throw new Error('This version supports UTC schedules only.');
  }
  const seconds = parseCron(cron);
  if (seconds === null) throw new Error('Expected one daily schedule, such as 15 9 * * *.');
  const validName = typeof document.name === 'string' && document.name.trim();
  return { filename, name: (validName || filename).slice(0, 100), cron: cronAt(seconds) };
}

export function mergeWorkflows(state, imported, plan) {
  const other = plan === 'baseline' ? 'candidate' : 'baseline';
  const byId = new Map();
  for (const job of state.workflows) byId.set(job.id, { ...job, [plan]: '' });
  for (const file of imported) {
    if (!file.filename || file.filename.length > 255) throw new Error('The filename is too long or empty.');
    const id = 'file-' + file.filename.toLowerCase();
    const job = byId.get(id) ?? newWorkflow(id, file.name);
    byId.set(id, { ...job, [plan]: file.cron });
  }
  const workflows = [...byId.values()].filter(job => job[plan] || job[other]);
  if (workflows.length > MAX_WORKFLOWS) throw new Error('Both plans together can contain at most ' + MAX_WORKFLOWS + ' distinct files.');
  return { ...state, workflows };
}

export function encodeProfile(state) {
  return JSON.stringify({ version: 1, ...state }, null, 2) + '\n';
}

export function readProfile(source) {
  let data;
  try {
    data = JSON.parse(source);
  } catch {
    throw new Error('Select a valid JSON profile.');
  }
  const integer = value => Number.isSafeInteger(value);
  const nullableInt = value => value === null || integer(value);
  const string = (value, max) => typeof value === 'string' && value.length <= max;
  if (data?.version !== 1 || !['rolling', 'fixed'].includes(data.mode) ||
      !['quota', 'window', 'reserve', 'delay'].every(key => integer(data[key])) ||
      !Array.isArray(data.workflows) || data.workflows.length < 1 || data.workflows.length > MAX_WORKFLOWS) {
    throw new Error('This file is not a supported Quota Rehearsal profile.');
  }
  const ids = new Set();
  const workflows = data.workflows.map(row => {
    if (!row || !string(row.id, 260) || !row.id || ids.has(row.id) ||
        !string(row.name, 100) || !string(row.baseline, 60) || !string(row.candidate, 60) ||
        !nullableInt(row.requests) || !nullableInt(row.offset) || !integer(row.shift)) {
      throw new Error('The profile contains a missing, duplicate, or invalid workflow.');
    }
    ids.add(row.id);
    const { id, name, baseline, candidate, requests, offset, shift } = row;
    return { id, name, baseline, candidate, requests, offset, shift };
  });
  const { mode, quota, window, reserve, delay } = data;
  return { mode, quota, window, reserve, delay, workflows };
}
