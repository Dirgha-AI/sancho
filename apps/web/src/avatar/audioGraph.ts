export interface FollowGraph {
  readonly context: AudioContext;
  readonly analyser: AnalyserNode;
  readonly source: MediaElementAudioSourceNode;
}

export type CreateGraph = (element: HTMLMediaElement) => FollowGraph;

const graphs = new WeakMap<HTMLMediaElement, FollowGraph>();

function createDefaultGraph(element: HTMLMediaElement): FollowGraph {
  const AudioContextCtor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
  if (!AudioContextCtor) throw new Error("AudioContext unavailable");
  const context = new AudioContextCtor();
  const source = context.createMediaElementSource(element);
  const analyser = context.createAnalyser();
  analyser.fftSize = 512;
  source.connect(context.destination);
  source.connect(analyser);
  return { context, analyser, source };
}

export function getFollowGraph(element: HTMLMediaElement, create: CreateGraph = createDefaultGraph): FollowGraph {
  const cached = graphs.get(element);
  if (cached) return cached;
  const graph = create(element);
  graph.source.connect(graph.context.destination);
  graph.source.connect(graph.analyser);
  graphs.set(element, graph);
  return graph;
}

declare global {
  var webkitAudioContext: typeof AudioContext | undefined;
}
