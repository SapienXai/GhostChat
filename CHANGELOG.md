# Changelog

All notable changes to GhostChat will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.12.2] — Candidate

- Retry initial Website and Global discovery sooner and preserve healthy WebRTC channels when Artico reconnects.
- Queue pending messages during connection setup and retry eligible short text through the authorized room relay. Delivery requires a recipient acknowledgement.
- Offer relay fallback from chat with room-specific confirmation and revocation in extension settings.
- Add local diagnostics with build and protocol information, ICE and channel state, delivery counters, and a redacted clipboard export.

## [0.5.1] - 2025-01-XX

### Added
- Launch of GhostChat by SapienX team with Web3-focused features
- Web3-focused features and AI companion integration
- Enhanced security features for DeFi and blockchain interactions
- Smart contract safety checks and warnings
- Decentralized peer-to-peer messaging with WebRTC
- Real-time on-site chat for Web3 communities
- AI-powered insights and contract analysis
- Modern UI with SapienX branding and ghost theme

### Changed
- Updated project metadata and branding
- Enhanced description to focus on Web3 and DeFi use cases
- Improved keywords for better discoverability in Web3 space
- Updated repository and homepage URLs to SapienX organization

### Technical
- Initial release version 0.5.1
- Updated Firefox extension ID to ghostchat@sapienx.app
- Refreshed package.json with SapienX team authorship
- Clean changelog starting from version 2.0.0

---

*GhostChat 0.5.1 represents the initial release by the SapienX team, designed specifically for Web3 communities with AI-powered security features.*
