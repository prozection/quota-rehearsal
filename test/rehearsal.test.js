import assert from 'node:assert/strict';
import test from 'node:test';
import { analyze, asClock, cronAt, parseCron, simulate, suggest, validate } from '../src/model.js';
import { encodeProfile, example, mergeWorkflows, newWorkflow, readProfile, readWorkflow } from '../src/profile.js';

function job(id, candidate, requests, offset = 0, shift = 0) {
  return { ...newWorkflow(id, id), candidate, requests, offset, shift };
}

test('the example reproduces the delayed collision and finds the minimum repair', () => {
  const state = example();
  assert.deepEqual(validate(state), []);
  const { baseline, candidate } = analyze(state);
  assert.deepEqual([baseline.nominal.peak, baseline.delayed.peak], [40, 40]);
  assert.deepEqual([candidate.nominal.peak, candidate.delayed.peak], [75, 75]);
  assert.deepEqual(candidate.delayed.contributors.map(item => item.requests), [40, 35]);
  assert.equal(simulate(state.workflows, state, 'candidate', false, { sync: 1 }).peak, 40);
  assert.equal(simulate(state.workflows, state, 'candidate', true, { sync: 1 }).peak, 75);
  const answer = suggest(state, candidate.delayed);
  assert.equal(answer.status, 'found');
  assert.equal(answer.optimal, true);
  assert.deepEqual(answer.edits.map(edit => edit.next), ['6 9 * * *']);
  assert.equal(answer.edits[0].shift, 2);
  assert.equal(answer.peak, 40);
});

test('each supported window model counts its own midnight and boundary cases', () => {
  const state = {
    ...example(), delay: 0,
    workflows: [job('A', '59 23 * * *', 40, 59), job('B', '0 0 * * *', 35)]
  };
  const result = () => simulate(state.workflows, state, 'candidate');
  assert.equal(result().peak, 75);
  assert.equal(asClock(result().start), '23:59:01');
  state.mode = 'fixed';
  assert.equal(result().peak, 40);
  state.mode = 'rolling';
  state.workflows[0].offset = 0;
  assert.equal(result().peak, 40, 'batches exactly 60 seconds apart are in different windows');
  assert.equal(cronAt(-60), '59 23 * * *');
  assert.equal(cronAt(86400 + 60), '1 0 * * *');
});

test('unknown, oversized, locked and bounded search cases are reported distinctly', () => {
  const state = example();
  const outcome = (cap) => suggest(state, analyze(state).candidate.delayed, cap);
  state.workflows[1].requests = null;
  assert.equal(outcome().status, 'unknown');
  state.workflows[1].requests = 70;
  assert.equal(outcome().status, 'individual');
  state.workflows[1].requests = 35;
  assert.equal(outcome(0).status, 'limited');
  state.workflows[1].shift = 0;
  assert.equal(outcome().status, 'impossible');
  state.workflows[1].candidate = '';
  assert.equal(outcome().status, 'within');
  state.reserve = 21;
  assert.equal(outcome().status, 'individual');
});

test('minimizes the number of edited schedules before total moved minutes', () => {
  const state = { ...example(), delay: 0,
    workflows: [job('A', '0 9 * * *', 25), job('B', '0 9 * * *', 25, 0, 3), job('C', '0 9 * * *', 25, 0, 2)] };
  const outcome = suggest(state, analyze(state).candidate.delayed);
  assert.equal(outcome.status, 'found');
  assert.equal(outcome.edits.length, 1);
  assert.equal(Math.abs(outcome.edits[0].shift), 1);
  assert.equal(outcome.peak, 50);
});

test('treats day-frequency and timezone as explicit supported input restrictions', () => {
  assert.equal(parseCron(' 09  6 * * *  '), 6 * 3600 + 9 * 60);
  for (const expression of ['*/15 * * * *', '0 9 * * 1', '60 9 * * *', '0 24 * * *', '@daily']) {
    assert.equal(parseCron(expression), null);
  }
  const state = example();
  state.mode = 'fixed';
  state.window = 59;
  assert.ok(validate(state).some(error => error.includes('divide 24 hours')));
  state.mode = 'rolling';
  state.delay = 0;
  state.workflows[1].baseline = '0 1 * * *';
  assert.deepEqual(validate(state), []);
});

test('YAML import uses the workflow filename to retain request estimates across plans', () => {
  const yaml = "name: Report\non:\n  schedule:\n    - cron: '15 8 * * *'\n";
  const next = readWorkflow('report.yml', yaml);
  assert.equal(next.cron, '15 8 * * *');
  let state = mergeWorkflows({ ...example(), workflows: [] }, [next], 'baseline');
  assert.equal(state.workflows[0].candidate, '');
  state.workflows[0].requests = 12;
  state = mergeWorkflows(state, [readWorkflow('Report.yml', yaml.replace('15 8', '19 8'))], 'candidate');
  assert.equal(state.workflows.length, 1);
  assert.equal(state.workflows[0].requests, 12);
  assert.equal(state.workflows[0].candidate, '19 8 * * *');
  const tz = yaml + "      timezone: 'Europe/Istanbul'\n";
  assert.throws(() => readWorkflow('tz.yml', tz), /UTC schedules only/);
  assert.throws(() => readWorkflow('multiple.yml', yaml + "    - cron: '0 9 * * *'\n"), /exactly one cron/);
  assert.throws(() => readWorkflow('bad.yml', 'on: { schedule: [}'), /Could not read/);
  assert.throws(() => readWorkflow('alias.yml', "cron: &ref '0 9 * * *'\non:\n  schedule:\n    - cron: *ref\n"), /Could not read/);
});

test('JSON profiles round-trip and ignore keys outside the public format', () => {
  const state = example();
  assert.deepEqual(readProfile(encodeProfile(state)), state);
  const duplicate = { ...state, workflows: [state.workflows[0], state.workflows[0]] };
  assert.throws(() => readProfile(encodeProfile(duplicate)), /invalid workflow/);
  assert.throws(() => readProfile('{"version":2}'), /not a supported/);
  assert.deepEqual(readProfile(JSON.stringify({version: 1, ...state, unused: 'ignore'})), state);
  const row = job('__proto__', '0 0 * * *', 10);
  assert.equal(simulate([row], state, 'candidate').peak, 10);
});
