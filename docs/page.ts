// Draws the simulation. All facts come from simulation.ts; this file only shows them step by step.

import { CASES, SendOnce, runRetryLoop } from './simulation.ts';
import type { Case, Run, Step } from './simulation.ts';

type Side = 'loop' | 'once';
type Placed = { side: Side; step: Step };

function find<T extends Element>(selector: string, type: new () => T): T {
  const element = document.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Missing on the page: ${selector}`);
  return element;
}

const cases = find('#cases', HTMLElement);
const story = find('#story', HTMLElement);
const clock = find('#clock', HTMLElement);
const verdict = find('#verdict', HTMLElement);
const person = find('#person', HTMLElement);
const envelope = find('#envelope', HTMLTemplateElement);
const inbox = { loop: find('#loop-inbox', HTMLElement), once: find('#once-inbox', HTMLElement) };
const count = { loop: find('#loop-count', HTMLElement), once: find('#once-count', HTMLElement) };
const log = { loop: find('#loop-log', HTMLElement), once: find('#once-log', HTMLElement) };
const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

let playing = 0; // Each new run gets a number. An old run stops when it is no longer the newest.
let scenario: Case | undefined = CASES[0];
let sendOnce: SendOnce | undefined;
let loopCopies = 0;

const time = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1_000) % 60).padStart(2, '0')}`;
const copies = (n: number): string => (n === 1 ? '1 copy' : `${n} copies`);

function draw(side: Side, step: Step): void {
  if (step.kind === 'mail') {
    const mail = envelope.content.cloneNode(true);
    inbox[side].append(mail);
    const last = inbox[side].lastElementChild?.querySelector('time');
    if (last) last.textContent = time(step.at);
    count[side].textContent = copies(inbox[side].childElementCount);
    return;
  }
  const line = document.createElement('li');
  line.className = step.kind;
  const at = document.createElement('time');
  at.textContent = time(step.at);
  const text = document.createElement('span');
  text.textContent = step.text;
  if (step.kind === 'row') {
    const state = document.createElement('b');
    state.textContent = step.state;
    text.prepend(state, ' ');
  }
  line.append(at, text);
  log[side].append(line);
}

/** Shows the steps in time order. Long waits are made short, but the order is kept. */
async function play(steps: Placed[]): Promise<boolean> {
  playing += 1;
  const mine = playing;
  let now = steps[0]?.step.at ?? 0;
  for (const { side, step } of steps) {
    if (!calm.matches) await new Promise((next) => setTimeout(next, Math.min(700, 220 + (step.at - now) / 60)));
    if (mine !== playing) return false;
    now = step.at;
    clock.textContent = time(now);
    draw(side, step);
  }
  return true;
}

function showResult(once: Run): void {
  person.hidden = !once.needsPerson;
  const numbers = `Retry loop: ${copies(loopCopies)}. send-once: ${copies(once.copies)}.`;
  let lesson = 'No answer is not a no.';
  if (once.needsPerson) lesson = 'send-once does not know if the mail is there, so it asks you.';
  else if (loopCopies === once.copies) lesson = 'Here the simple loop was right too. The first mail was really lost.';
  if (once.copies > 1) lesson = `You said no, so it sent again. It trusts the person.${once.needsPerson ? ' Now it asks again.' : ''}`;
  verdict.textContent = `${numbers} ${lesson}`;
}

async function start(): Promise<void> {
  if (!scenario) return;
  for (const side of ['loop', 'once'] as const) {
    inbox[side].replaceChildren();
    log[side].replaceChildren();
    count[side].textContent = copies(0);
  }
  person.hidden = true;
  story.textContent = scenario.story;
  verdict.textContent = 'Running.';
  sendOnce = new SendOnce(scenario);
  const loop = await runRetryLoop(scenario);
  const once = await sendOnce.run();
  loopCopies = loop.copies;
  const steps: Placed[] = [
    ...loop.steps.map((step): Placed => ({ side: 'loop', step })),
    ...once.steps.map((step): Placed => ({ side: 'once', step })),
  ];
  if (await play(steps.sort((a, b) => a.step.at - b.step.at))) showResult(once);
}

async function answer(arrived: boolean): Promise<void> {
  if (!sendOnce) return;
  person.hidden = true;
  verdict.focus(); // The buttons are gone now, so the keyboard needs a new place.
  const run = await sendOnce.personSays(arrived);
  if (await play(run.steps.map((step) => ({ side: 'once', step })))) showResult(run);
}

for (const item of CASES) {
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'radio';
  input.name = 'case';
  input.value = item.id;
  input.checked = item === scenario;
  input.addEventListener('change', () => {
    scenario = item;
    void start();
  });
  const name = document.createElement('span');
  name.textContent = item.name;
  label.append(input, name);
  cases.append(label);
}
find('#again', HTMLButtonElement).addEventListener('click', () => void start());
find('#arrived', HTMLButtonElement).addEventListener('click', () => void answer(true));
find('#not-arrived', HTMLButtonElement).addEventListener('click', () => void answer(false));
void start();
