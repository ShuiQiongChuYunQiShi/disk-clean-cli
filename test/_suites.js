// test/_suites.js — 套件清单的单一求值事实源（P1-14）
//
// 旧实现：test/all.js 里的 `const suites = [...]` 由 docs-consistency 用正则从源码
// 文本里提取，再剥注释——数组里被注释掉的套件能绕过"写了测试必须注册"的门禁。
// 现在清单是本模块导出的真实数组：all.js 跑的是它，docs-consistency 比对的也是它，
// 门禁检查的是**求值后的清单**而不是源码文本，任何注释/拼接都无法伪造。
'use strict';

module.exports = [
  'engine-smoke.js',
  'engine-edge.js',
  'clean-safety.js',
  'organize-safety.js',
  'organize-plan.js',
  'junction-guard.js',
  'mft-twophase.js',
  'mft-cache.js',
  'safety-gates.js',
  'statefile.js',
  'task-runner.js',
  'dedup-cross-volume.js',
  'oddities.js',
  'recyclebin.js',
  'restore.js',
  'cli-and-config.js',
  'serve-integration.js',
  'serve-routes-golden.js',
  'gui-smoke.js',
  'gui-i18n.js',
  'gui-e2e.js',
  'cli-i18n.js',
  'mcp-protocol.js',
  'dsh-config.js',
  'rules-integrity.js',
  'version-consistency.js',
  'ci-workflow.js',
  'repo-refs.js',
  'docs-consistency.js',
  'build-fingerprint.js',
  'approval-gate.js',
  'release-env.js',
  'release-gate-args.js',
  'report-provenance.js',
  'report-history.js',
  'category-coverage.js',
  'capability-matrix.js',
  'wharf-doc-consistency.js',
  'similar-images.js',
  'e2e-cleanup.js',
  'ps1-ascii.js',
  'winget-manifest.js',
  'update-release-status.js',
  'exec-summary.js',
];
