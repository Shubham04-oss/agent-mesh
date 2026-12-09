# Skill: Teammate Agent Handoff

When delegating or requesting information from a teammate's agent:
1. Include only the minimum scoped context required to answer the question.
2. Specify the expected output format and deadline.
3. If the teammate's agent is offline, let the cloud relay queue the request and resume once `peer.reply` arrives.
