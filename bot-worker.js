import {createTableRunner, DEFAULT_MODEL} from './lab/table-agents.js?v=1.1.20261130175523';

const decide = createTableRunner();
self.onmessage = ({data}) => {
  self.postMessage({revision:data.revision, modelId:data.modelId ?? DEFAULT_MODEL, ...decide(data)});
};
