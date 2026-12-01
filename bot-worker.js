import {createTableRunner, DEFAULT_MODEL} from './lab/table-agents.js?v=1.2.20261202025125';

const decide = createTableRunner();
self.onmessage = ({data}) => {
  self.postMessage({revision:data.revision, modelId:data.modelId ?? DEFAULT_MODEL, ...decide(data)});
};
