import { any, fromStep, ref, rl, step, textFile } from '../_helpers.mjs';

const CSV = 'Email,First Name\nimp1@example.com,Imp1\nimp2@example.com,Imp2\n';
const importId = ref('Create import');
const CREATED = fromStep('Create import');

const getImport = (name) =>
  step(name, 'contacts', 'getImport', { contactImportId: importId });

export default {
  name: 'contacts: import a CSV, follow its status, list imports',
  steps: [
    step('Create segment', 'segments', 'create', { segmentName: 'Imported' }),
    {
      name: 'Create import',
      resource: 'contacts',
      operation: 'createImport',
      input: [
        {
          rows: 2,
          $binary: textFile(CSV, { fileName: 'e2e.csv', mimeType: 'text/csv' }),
        },
      ],
      params: {
        contactImportBinaryProperty: 'data',
        contactImportFields: {
          columnMap: '{"email":"Email","first_name":"First Name"}',
          fileName: 'contacts.csv',
          onConflict: 'upsert',
          segments: { segments: [{ id: ref('Create segment') }] },
        },
      },
    },
    getImport('Get queued import'),
    { name: 'Wait 10 s', clock: { advance: '10s' } },
    getImport('Get running import'),
    { name: 'Wait 10 s more', clock: { advance: '10s' } },
    getImport('Get import'),
    step('List imports', 'contacts', 'listImports', {
      returnAll: false,
      limit: 5,
    }),
    step('List completed imports', 'contacts', 'listImports', {
      returnAll: false,
      limit: 5,
      contactImportFilters: { status: 'completed' },
    }),
    step('List 1 import', 'contacts', 'listImports', {
      returnAll: false,
      limit: 1,
    }),
    step('List segment contacts', 'contacts', 'list', {
      returnAll: true,
      segmentIdFilter: rl(ref('Create segment')),
    }),
    step('Get imported contact', 'contacts', 'get', {
      contactIdentifier: rl('imp1@example.com'),
    }),
    step('Get missing import', 'contacts', 'getImport', {
      contactImportId: '00000000-0000-0000-0000-000000000000',
    }),
    step('Import without file', 'contacts', 'createImport', {
      contactImportBinaryProperty: 'nope',
    }),
  ],
  expect: {
    steps: {
      'Create import': {
        json: { id: any('string'), object: 'contact_import' },
      },
      'Get queued import': { json: { id: CREATED, status: 'queued' } },
      'Get running import': { json: { id: CREATED, status: 'in_progress' } },
      'Get import': {
        json: {
          id: CREATED,
          status: 'completed',
          counts: { total: 2, failed: 0 },
        },
      },
      'List imports': { json: [{ id: CREATED }] },
      'List completed imports': {
        json: [{ id: CREATED, status: 'completed' }],
      },
      'List 1 import': { items: 1 },
      'List segment contacts': {
        json: [{ email: 'imp2@example.com' }, { email: 'imp1@example.com' }],
      },
      'Get imported contact': {
        json: { email: 'imp1@example.com', first_name: 'Imp1' },
      },
      'Get missing import': { error: { statusCode: 404 } },
      'Import without file': {
        error: { message: /Binary property "nope" not found/ },
      },
    },
    requests: [
      {
        step: 'Create import',
        method: 'POST',
        path: '/contacts/imports',
        body: {
          file: { filename: 'contacts.csv', size: Buffer.byteLength(CSV) },
          column_map: '{"email":"Email","first_name":"First Name"}',
          on_conflict: 'upsert',
          segments: (s) => /^\[\{"id":"[^"]+"\}\]$/.test(s),
        },
      },
      {
        step: 'List completed imports',
        method: 'GET',
        path: '/contacts/imports',
        query: { status: 'completed', limit: '5' },
      },
      {
        step: 'Import without file',
        method: 'POST',
        path: '/contacts/imports',
        count: 0,
      },
    ],
  },
};
