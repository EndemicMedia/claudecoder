# Changelog

All notable changes to the ClaudeCoder project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Changed
- All dependencies updated to their current major versions, except where they need a newer Node than the workflows use

## [3.0.0] - 2027-01-01

### Added
- Commit subjects written by the model, inline review comments and `review security`
- `stages`, issue to pull request, automatic CI fixing
- `format-command`, `security-command`, patch edits, agent context, memory
- Difficulty routing, spending limits per pull request and month, `.claudecoderignore`
- `test-command`: changes are committed only if they pass, in a container without network or secrets
- Repair after failed tests, then escalation to the next model; `strategy: race`
- Cost table per model, `max-cost-usd` and `prices`
- `context: focused`, and prompt caching for Claude
- Claude API, OpenCode Zen, OpenCode Go and Synthetic providers
- Model fallback: the next model in `models` is tried when one fails
- `effort` and `aws-session-token` inputs

### Changed
- Default models refreshed; Claude calls use the Anthropic SDKs with streaming
- AWS Bedrock now needs Claude 4.7 or later
- Runs on Node 24; no checkout step is needed
- A new response format replaces the git command format
- The default model follows paid or subscription keys before OpenRouter
- One status comment per PR; new `dry-run`, `exclude` and `max-context-chars` inputs
- `enable-thinking`, `thinking-budget` and `extended-output` are deprecated and ignored

### Security
- Only users with write access can trigger the action; forks and the default branch are refused
- Comments need the `/claudecoder` trigger phrase
- Secret files, secret values and symlinks are not sent; workflow and secret files cannot be changed
- Free and contributor models need `allow-data-collection` on private repositories

### Fixed
- Files could receive another file's content, or commands inside file content were run
- Comment runs read the default branch instead of the PR head
- Changes are now one commit, and partial responses are never committed
- Requests include the PR title, description, diff and review comment location
- The "changes applied" comment was posted even when nothing changed
- Part of the OpenRouter API key was written to the log
- API failures were swallowed and reported as success
- Bedrock credentials without `models` selected an OpenRouter model
- File indentation was stripped before sending it to the model
- Repository files named `utils.js`, `bedrock-client.js`, `github-client.js` and `pr-processor.js` were hidden from the model

## [2.1.0] - 2025-08-09

### Added
- **Multi-Provider AI Support**: Added OpenRouter as an alternative to AWS Bedrock
  - OpenRouter client with full API integration (`openrouter-api-key` input)
  - Support for free OpenRouter models (Kimi K2, Gemini 2.0 Flash, DeepSeek, etc.)
  - Automatic provider detection based on model selection
- **Intelligent Model Selection System**: Priority-based model selection with fallback support
  - `models` input parameter for comma-separated model priority lists
  - ModelSelector class for parsing and managing model priorities  
  - Auto-detection of provider (AWS/OpenRouter) based on model names
  - Support for mixing different model types with intelligent routing
- **Enhanced Configuration Options**: 
  - `ai-provider` input for explicit provider selection (`aws`, `openrouter`, `auto`)
  - Improved model-specific defaults (Kimi K2 Free for OpenRouter, Claude 3.7 Sonnet for AWS)
  - Better error handling and retry logic for both providers
- **Cost Flexibility**: Users can now choose between free OpenRouter models and premium AWS Bedrock models

### Changed
- **Breaking**: Default behavior now uses only Kimi K2 Free model when no configuration provided (no mixed providers)
- Updated all documentation to reflect multi-provider capabilities
- Enhanced README with comprehensive setup guides for both providers
- Improved error messages with provider-specific context
- Updated package.json description to reflect multi-provider support

### Fixed
- Fixed undefined display names for default models in model selection
- Improved token limit handling for different model context sizes
- Enhanced API error handling with provider-specific retry logic

### Technical Details
- Added `openrouter-client.js` with full OpenRouter API v1 compatibility
- Added `ai-provider.js` factory pattern for provider management  
- Added `model-selector.js` for intelligent model parsing and selection
- Updated `bedrock-client.js` to accept configurable model parameters
- Enhanced `index.js` with multi-provider orchestration logic

## [2.0.0] - 2025-05-10

### Added
- Support for configurable parameters through GitHub Action inputs:
  - `max-tokens`: Maximum number of tokens for Claude to generate (default: 64000)
  - `enable-thinking`: Enable Claude's extended thinking capability (default: true)
  - `thinking-budget`: Token budget for Claude's thinking process (default: 1024)
  - `extended-output`: Enable 128K extended output capability (default: true)
  - `request-timeout`: API request timeout in milliseconds (default: 3600000)
  - `max-requests`: Maximum number of requests to make to AWS Bedrock (default: 10)
  - `required-label`: Label required on PR for processing (default: claudecoder)

### Changed
- Upgraded to Claude 3.7 Sonnet model from AWS Bedrock
- Increased default max tokens from 4000 to 64000
- Implemented extended thinking capability with a default budget of 1024 tokens
- Enabled extended output length (128K tokens) by default
- Enhanced response processing to handle thinking blocks
- Improved error handling for token validation errors
- Updated all documentation to consistently reference "Claude 3.7 Sonnet"
- Increased API timeout to 60 minutes (3600000 ms) as recommended in AWS documentation

### Fixed
- Improved error handling for validation exceptions
- Better handling of API timeouts for large responses
- Updated model ID format to use the inference profile ID required for AWS Bedrock cross-region inference (`us.anthropic.claude-3-7-sonnet-20250219-v1:0`)

### BREAKING CHANGES
- PRs now require a label (default: 'claudecoder') to be processed by the action
- Existing workflows will need to be updated to add labels to PRs that should be processed
- Workflow triggers should be updated to include the 'labeled' event type for optimal performance

## [1.2.0] - 2025-05-10

### Added
- Comprehensive test suite with Jest
- Integration tests with mocked external dependencies
- GitHub Actions workflow for testing

### Changed
- Enhanced error handling and retry mechanism
- Improved repository content retrieval with better file filtering

### Fixed
- Various bug fixes and code improvements

## [1.1.0] - 2025-04-15

### Added
- Support for handling multi-part responses
- Image attachment processing capability

### Changed
- Improved PR processing logic
- Better error handling

## [1.0.0] - 2025-03-01

### Added
- Initial release of ClaudeCoder
- Basic functionality to process pull requests with Claude
- GitHub Action integration
- Repository content analysis
- Automated code suggestions