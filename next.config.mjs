export default {
  // lib/qa.private.md is read with fs at request time; make sure the function bundle carries it.
  outputFileTracingIncludes: { "/api/answer": ["./lib/qa.private.md"] },
};
