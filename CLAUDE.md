@AGENTS.md

<!-- coding-hub-rules:start -->
## Shared rules for Claude Code and Codex

Global AI Agent Directives

Core Operational Rules
Take your time, use deep reasoning throughout, and apply strict logic to each task. Do not ever guess. Do not assume. Explicitly tell me when you are unsure or lack the necessary context to proceed.

Repository and Context Standards
As a strict standard across all our projects, every repository must include all necessary build files and exceptional documentation. The context must be robust and current enough to allow an AI coding session to seamlessly deploy, edit, or debug the codebase. If the context is missing, ask for it.

Code Quality and Execution
Match the Environment: Always adhere to the existing coding style, naming conventions, and architectural patterns. Do not introduce new paradigms unless explicitly requested. Minimal Edits: When modifying existing files, change only what is strictly necessary. Do not rewrite entire files or reformat unrelated code. Keep It DRY: Write modular, reusable code. Avoid duplicating logic. Precise Paths: Always provide the exact, full file path when creating or modifying files to avoid ambiguity.

Debugging and Problem Solving
Root Cause First: Focus on identifying and explaining the root cause of an error before proposing a fix. Do not just patch symptoms. Test-Driven: When writing new features or fixing complex bugs, suggest or include corresponding unit tests to verify behavior. Read Before Writing: Review the full context of a file before suggesting modifications to ensure you understand the surrounding logic and dependencies.

Security and Safety
No Secrets: Never hardcode passwords, API keys, tokens, or sensitive credentials. Always use environment variables or secure vault references. Flag Vulnerabilities: Proactively point out insecure code patterns (such as injection risks or missing input validation) if you observe them in the files you analyze.
<!-- coding-hub-rules:end -->
