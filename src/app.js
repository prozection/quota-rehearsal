import { MAX_WORKFLOWS, analyze, asClock, suggest, validate } from './model.js';
import { blank, encodeProfile, example, MAX_FILE_SIZE, mergeWorkflows, newWorkflow, readProfile, readWorkflow } from './profile.js';

const $ = id => document.getElementById(id);
const format = new Intl.NumberFormat('en-US');
const fields = ['quota', 'window', 'reserve', 'delay'];
const workFields = [
  ['name', 'Workflow', 'Daily report'],
  ['baseline', 'Current cron', '0 9 * * *'],
  ['candidate', 'Proposed cron', '5 9 * * *'],
  ['requests', 'Requests', '40', 1_000_000],
  ['offset', 'Request offset (s)', '310', 86_399],
  ['shift', 'Max shift (min)', '0', 30]
];
let state = example();
let examplePristine = true;
let dirty = true;
let sequence = 1;

function element(tag, value = '', className = '') {
  const node = document.createElement(tag);
  node.textContent = value;
  if (className) node.className = className;
  return node;
}

function control(key, label, value, placeholder, index, max) {
  const field = element('label');
  const input = element('input');
  input.setAttribute('aria-label', label + ' · row ' + (index + 1));
  input.name = key;
  input.type = max === undefined ? 'text' : 'number';
  input.placeholder = placeholder;
  input.value = value ?? '';
  input.autocomplete = 'off';
  if (max !== undefined) {
    input.min = 0;
    input.max = max;
    input.step = 1;
  } else {
    input.maxLength = key === 'name' ? 100 : 60;
    if (key !== 'name') {
      input.className = 'mono';
      input.spellcheck = false;
    }
  }
  input.addEventListener('input', () => {
    const job = state.workflows[index];
    job[key] = max !== undefined ? input.valueAsNumber : input.value;
    if (input.value === '') job[key] = max !== undefined ? (key === 'shift' ? 0 : null) : '';
    makeDirty();
  });
  field.append(element('span', label), input);
  return field;
}

function renderRows() {
  const rows = element('div', '', 'rows');
  const heading = element('div', '', 'columns');
  heading.setAttribute('aria-hidden', 'true');
  workFields.forEach(([, label]) => heading.append(element('span', label)));
  rows.append(heading);
  state.workflows.forEach((job, index) => {
    const row = element('div', '', 'job-row');
    for (const [key, label, placeholder, max] of workFields) {
      row.append(control(key, label, job[key], placeholder, index, max));
    }
    const remove = element('button', '×', 'remove');
    remove.type = 'button';
    remove.disabled = state.workflows.length === 1;
    remove.setAttribute('aria-label', 'Remove ' + (job.name || 'workflow ' + (index + 1)));
    remove.addEventListener('click', () => {
      state.workflows.splice(index, 1);
      makeDirty();
      renderRows();
      $('workflow-list').querySelectorAll('input[name=name]')[Math.min(index, state.workflows.length - 1)]?.focus();
    });
    row.append(remove);
    rows.append(row);
  });
  $('workflow-list').replaceChildren(rows);
  $('add').disabled = state.workflows.length >= MAX_WORKFLOWS;
}

function renderInputs() {
  $('mode').value = state.mode;
  fields.forEach(key => { $(key).value = state[key] ?? ''; });
  renderRows();
}

function notice(message = '', error = false) {
  const box = $('notice');
  box.textContent = message;
  box.hidden = !message;
  box.style.color = error ? '#842d14' : '#2f573b';
}

function showErrors(errors) {
  const box = $('validation');
  box.hidden = !errors.length;
  const list = element('ul');
  errors.forEach(error => list.append(element('li', error)));
  box.replaceChildren(list);
}

function showStatus(message, type) {
  const status = $('status');
  status.textContent = message;
  status.className = 'status ' + type;
}

function makeDirty() {
  examplePristine = false;
  showErrors([]);
  if (dirty) return;
  dirty = true;
  showStatus('Run again', 'unknown');
  const action = $('recommendation').querySelector('button');
  if (action) action.disabled = true;
}

function resetResults(message) {
  showStatus('Ready', 'unknown');
  $('conditions').textContent = 'Both plans use the same quota settings.';
  $('comparison').replaceChildren();
  $('legend').hidden = true;
  $('peak').textContent = message;
  $('recommendation').replaceChildren(element('h3', 'Schedule suggestion'), element('p', 'Run the simulation to see a suggested schedule change.'));
}

function percent(value, scale) {
  return Math.max(0, Math.min(100, 100 * value / scale));
}

function renderPlan(name, result, capacity, scale) {
  const row = element('div', '', 'plan');
  const meter = element('div', '', 'meter');
  for (const [key, fillClass] of [['nominal', ''], ['delayed', result.delayed.peak > capacity ? 'risk' : 'soft']]) {
    const track = element('div', '', 'track');
    const fill = element('span', '', 'fill ' + fillClass);
    fill.style.width = percent(result[key].peak, scale) + '%';
    track.append(fill);
    meter.append(track);
  }
  const line = element('span', '', 'limit');
  line.style.left = percent(capacity, scale) + '%';
  meter.append(line);
  meter.setAttribute('aria-hidden', 'true');
  const prefix = result.delayed.missing.length ? '≥' : '';
  const count = element('div', prefix + format.format(result.delayed.peak), 'plan-value' + (result.delayed.peak > capacity ? ' risk' : ''));
  count.append(element('small', prefix + format.format(result.nominal.peak) + ' on time'));
  row.append(element('div', name, 'plan-label'), meter, count);
  row.setAttribute('aria-label', name + '. On time: ' + prefix + result.nominal.peak + ', with delays: ' + prefix + result.delayed.peak + ' requests.');
  return row;
}

function renderPeak(peak) {
  const nextDay = peak.end >= 86400 ? ' (+1 day)' : '';
  const box = $('peak');
  const caption = element('div', '', 'peak-head');
  caption.append(element('strong', 'Busiest window in the proposed plan'),
    element('code', asClock(peak.start) + ' – ' + asClock(peak.end) + nextDay + ' UTC'));
  box.replaceChildren(caption);
  if (peak.contributors.length) {
    const tags = element('div', '', 'chips');
    peak.contributors.forEach(job => {
      const tag = element('span', job.name + ' · ' + format.format(job.requests));
      tag.title = 'Requests at ' + asClock(job.time) + ' UTC. Up to ' + job.delay + ' s of delay.';
      tags.append(tag);
    });
    box.append(tags);
  } else {
    box.append(element('p', 'This plan has no modeled requests.'));
  }
  if (peak.missing.length) {
    box.append(element('p', 'Missing profiles · ' + peak.missing.join(', ')));
  }
}

function renderRecommendation(result, capacity) {
  const panel = $('recommendation');
  const title = element('h3', 'Schedule suggestion');
  panel.replaceChildren(title);
  if (result.status === 'found') {
    title.textContent = result.optimal ? 'Smallest schedule change' : 'Suggested schedule change';
    panel.append(element('p', 'New peak with delays: ' + format.format(result.peak) + ' / ' + format.format(capacity) + ' requests.' +
      (result.optimal ? '' : ' The search reached its limit. A smaller change may be possible.')));
    const list = element('ul', '', 'shift-list');
    for (const edit of result.edits) {
      const li = element('li');
      li.append(element('strong', edit.name), element('code', edit.old), element('span', '→'), element('code', edit.next),
        element('span', (edit.shift > 0 ? '+' : '') + edit.shift + ' min'));
      list.append(li);
    }
    panel.append(list);
    const apply = element('button', 'Apply to proposed plan', 'button outline');
    apply.type = 'button';
    apply.addEventListener('click', () => {
      if (dirty) return;
      for (const edit of result.edits) {
        const job = state.workflows.find(entry => entry.id === edit.id);
        job.candidate = edit.next;
      }
      examplePristine = false;
      renderRows();
      run();
    });
    panel.append(apply);
    return;
  }
  const messages = {
    unknown: 'Complete the missing request profiles in the proposed plan. The peak covers only workflows with estimates.',
    within: 'The proposed plan fits the available quota under the modeled request counts and delays.',
    individual: 'These workflows each exceed the available quota on their own. A schedule shift cannot fix their request counts. ' + (result.jobs ?? []).join(', '),
    impossible: 'No schedule fits the available quota within the allowed shifts.',
    limited: 'The search reached its limit before finding a schedule that fits the quota.'
  };
  panel.append(element('p', messages[result.status]));
}

function run() {
  const errors = validate(state);
  showErrors(errors);
  if (errors.length) {
    dirty = true;
    resetResults('Review the highlighted inputs and run the simulation again.');
    showStatus('Check inputs', 'unknown');
    return;
  }
  dirty = false;
  const { baseline, candidate } = analyze(state);
  const capacity = state.quota - state.reserve;
  const scale = Math.max(1, capacity, baseline.delayed.peak, candidate.delayed.peak);
  const profileMissing = candidate.delayed.missing.length > 0;
  if (candidate.delayed.peak > capacity) showStatus('Over quota', 'risk');
  else if (profileMissing) showStatus('Missing profiles', 'unknown');
  else showStatus('Within modeled quota', 'ok');

  const modes = { rolling: 'rolling window', fixed: 'fixed window' };
  const effective = format.format(capacity) + ' available requests';
  $('conditions').textContent = effective + ' · ' + format.format(state.window) + ' s ' + modes[state.mode] + ' · 0–' + format.format(state.delay) + ' s delay';
  $('comparison').replaceChildren(renderPlan('Current plan', baseline, capacity, scale),
    renderPlan('Proposed plan', candidate, capacity, scale));
  $('legend').hidden = false;
  renderPeak(candidate.delayed);
  renderRecommendation(suggest(state, candidate.delayed), capacity);
}

for (const key of fields) {
  $(key).addEventListener('input', () => {
    state[key] = $(key).valueAsNumber;
    makeDirty();
  });
}
$('mode').addEventListener('change', () => {
  state.mode = $('mode').value;
  makeDirty();
});
$('run').addEventListener('click', run);

$('add').addEventListener('click', () => {
  if (state.workflows.length === MAX_WORKFLOWS) return;
  let id;
  do { id = 'flow-' + sequence++; } while (state.workflows.some(job => job.id === id));
  state.workflows.push(newWorkflow(id));
  renderRows();
  makeDirty();
  $('workflow-list').querySelector('div.job-row:last-child input')?.focus();
});

function loadExample() {
  state = example();
  examplePristine = true;
  dirty = true;
  notice();
  renderInputs();
  run();
}

$('sample').addEventListener('click', loadExample);
$('new-plan').addEventListener('click', () => {
  state = blank();
  dirty = true;
  examplePristine = false;
  notice();
  showErrors([]);
  renderInputs();
  resetResults('Add a workflow or import GitHub Actions YAML files.');
});

for (const button of document.querySelectorAll('[data-upload]')) {
  button.addEventListener('click', () => $(button.dataset.upload).click());
}

for (const [inputId, plan] of [['baseline-files', 'baseline'], ['candidate-files', 'candidate']]) {
  const input = $(inputId);
  input.addEventListener('change', async () => {
    const files = Array.from(input.files);
    input.value = '';
    if (!files.length) return;
    if (files.length > MAX_WORKFLOWS || files.some(file => file.size > MAX_FILE_SIZE)) {
      notice('Each plan supports up to 30 files. Each file must be under 200 KB.', true);
      return;
    }
    if (new Set(files.map(file => file.name.toLowerCase())).size !== files.length) {
      notice('Duplicate filenames selected. Use a unique filename for each workflow.', true);
      return;
    }
    try {
      const selected = await Promise.all(files.map(async file => {
        try {
          return readWorkflow(file.name, await file.text());
        } catch (error) {
          throw new Error(file.name + ' · ' + error.message);
        }
      }));
      const previous = examplePristine ? { ...state, workflows: [] } : state;
      const other = plan === 'baseline' ? 'candidate' : 'baseline';
      const noOtherPlan = !previous.workflows.some(job => job[other].trim());
      state = mergeWorkflows(previous, selected, plan);
      if (noOtherPlan) state = mergeWorkflows(state, selected, other);
      notice(selected.length + (selected.length === 1 ? ' YAML file imported. ' : ' YAML files imported. ') +
        (noOtherPlan ? 'Schedules were copied to both plans on the first import. ' : '') +
        'Review the request profiles and run the simulation.');
      renderRows();
      makeDirty();
      if (noOtherPlan) resetResults('Schedules imported. Add their request profiles.');
      $('workflows').scrollIntoView({ block: 'nearest' });
    } catch (error) {
      notice(error.message, true);
      $('workflows').scrollIntoView({ block: 'nearest' });
    }
  });
}

$('profile-file').addEventListener('change', async event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > MAX_FILE_SIZE) throw new Error('The profile must be under 200 KB.');
    state = readProfile(await file.text());
    examplePristine = false;
    notice('Profile opened.');
    renderInputs();
    run();
  } catch (error) {
    notice(error.message, true);
  }
});

$('download').addEventListener('click', () => {
  if (fields.some(key => !Number.isSafeInteger(state[key])) ||
      state.workflows.some(job => ['requests', 'offset', 'shift'].some(key => job[key] !== null && !Number.isSafeInteger(job[key])))) {
    notice('Enter whole numbers in the numeric fields before downloading the profile.', true);
    return;
  }
  const url = URL.createObjectURL(new Blob([encodeProfile(state)], { type: 'application/json' }));
  const anchor = element('a');
  anchor.href = url;
  anchor.download = 'quota-profile.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
});

loadExample();
