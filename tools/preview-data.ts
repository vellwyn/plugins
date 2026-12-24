/** The sample databases the preview's picker offers: the shapes are what the app hands a plugin. */
import type { DatabaseProperty, DatabaseResult, DatabaseRow } from '../sdk/protocol';

export const DATABASES = {
  sample: { databaseId: 'sample-tasks', title: 'Tasks' },
  empty: { databaseId: 'sample-empty', title: 'Empty' },
} as const;
export type DatabaseChoice = keyof typeof DATABASES;

const options = (...list: [string, string, string][]) =>
  list.map(([id, name, color]) => ({ id, name, color }));

const properties: DatabaseProperty[] = [
  {
    id: 'status',
    name: 'Status',
    type: 'status',
    options: options(
      ['todo', 'To do', 'gray'],
      ['doing', 'Doing', 'blue'],
      ['done', 'Done', 'green'],
    ),
  },
  {
    id: 'priority',
    name: 'Priority',
    type: 'select',
    options: options(['low', 'Low', 'gray'], ['mid', 'Medium', 'yellow'], ['high', 'High', 'red']),
  },
  {
    id: 'tags',
    name: 'Tags',
    type: 'multi_select',
    options: options(['web', 'Web', 'blue'], ['docs', 'Docs', 'purple'], ['bug', 'Bug', 'red']),
  },
  { id: 'estimate', name: 'Estimate', type: 'number' },
  { id: 'due', name: 'Due', type: 'date' },
  { id: 'shipped', name: 'Shipped', type: 'checkbox' },
  { id: 'link', name: 'Link', type: 'url' },
  { id: 'email', name: 'Email', type: 'email' },
  { id: 'phone', name: 'Phone', type: 'phone' },
  { id: 'owner', name: 'Owner', type: 'person' },
  { id: 'key', name: 'ID', type: 'unique_id' },
  { id: 'created', name: 'Created', type: 'created_time' },
  { id: 'notes', name: 'Notes', type: 'text' },
];

const TITLES = [
  'Write the release notes',
  'Fix the login form',
  'Draft the pricing page',
  'Update the screenshots',
  'Answer support mail',
  'Plan the next release',
  'Clean up old branches',
  'Review the sign-up flow',
  'Add dark mode to emails',
  'Measure page load time',
  'Call the printer',
  'Sort the backlog',
];
const STATUS = ['done', 'doing', 'todo'];
const PRIORITY = ['high', 'mid', 'low', 'mid'];
const TAGS = [['docs'], ['bug', 'web'], ['web'], [], ['docs', 'web']];
const PEOPLE = ['Sam', 'Ren', 'Kai'];
const DAY = 86_400_000;
/** Days from today, so the sample always has something overdue, due today, this week and later. */
const DUE = [-6, -1, 0, null, 1, 2, 3, null, 5, 9, 20, null];

/** `2026-12-23`, by the clock of this computer. */
function inDays(days: number): string {
  const now = new Date();
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
}

function row(title: string, i: number): DatabaseRow {
  const due = DUE[i] ?? null;
  return {
    id: `row-${i + 1}`,
    title,
    values: {
      status: STATUS[i % 3],
      priority: PRIORITY[i % 4],
      tags: TAGS[i % 5]?.length ? TAGS[i % 5] : null,
      estimate: i === 3 ? null : ((i * 3) % 8) + 1,
      due: due === null ? null : { start: inDays(due) },
      shipped: STATUS[i % 3] === 'done',
      link: i % 2 ? 'https://example.com/a' : null,
      email: i % 3 ? null : 'sam@example.com',
      phone: null,
      owner: [PEOPLE[i % 3]],
      key: `TASK-${i + 1}`,
      created: Date.now() - (30 - i) * DAY,
      notes: i % 5 === 0 ? 'Ask before changing the wording.' : null,
    },
  };
}

export function sampleDatabases(): Record<string, DatabaseResult> {
  return {
    [DATABASES.sample.databaseId]: { properties, rows: TITLES.map(row) },
    [DATABASES.empty.databaseId]: { properties, rows: [] },
  };
}
