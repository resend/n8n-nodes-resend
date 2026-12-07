import { any, fromStep, ref, rl, textFile } from '../_helpers.mjs';

const CSV = 'Email,First Name\nimp1@example.com,Imp1\nimp2@example.com,Imp2\n';
const importId = ref('Create import');
const CREATED = fromStep('Create import');

const getImport = (name) => ({
  name,
  resource: 'contacts',
  operation: 'getImport',
  params: { contactImportId: importId },
});

export default {
  name: 'contacts: import a CSV, follow its status, list imports',
  steps: [
    {
      name: 'Create segment',
      resource: 'segments',
      operation: 'create',
      params: { segmentName: 'Imported' },
    },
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
    {
      name: 'List imports',
      resource: 'contacts',
      operation: 'listImports',
      params: { returnAll: false, limit: 5 },
    },
    {
      name: 'List completed imports',
      resource: 'contacts',
      operation: 'listImports',
      params: {
        returnAll: false,
        limit: 5,
        contactImportFilters: { status: 'completed' },
      },
    },
    {
      name: 'List 1 import',
      resource: 'contacts',
      operation: 'listImports',
      params: { returnAll: false, limit: 1 },
    },
    {
      name: 'List segment contacts',
      resource: 'contacts',
      operation: 'list',
      params: { returnAll: true, segmentIdFilter: rl(ref('Create segment')) },
    },
    {
      name: 'Get imported contact',
      resource: 'contacts',
      operation: 'get',
      params: { contactIdentifier: rl('imp1@example.com') },
    },
    {
      name: 'Get missing import',
      resource: 'contacts',
      operation: 'getImport',
      params: { contactImportId: '00000000-0000-0000-0000-000000000000' },
    },
    {
      name: 'Import without file',
      resource: 'contacts',
      operation: 'createImport',
      params: { contactImportBinaryProperty: 'nope' },
    },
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
