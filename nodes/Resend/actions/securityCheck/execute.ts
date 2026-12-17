import { createOperationRouter } from '../../transport';

import * as get from './get.operation';
import * as list from './list.operation';
import * as recheck from './recheck.operation';

export const execute = createOperationRouter({ get }, { list, recheck });
