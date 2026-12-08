/**
 * CI/CD Integration — generate CI/CD configuration files and pipeline
 * scripts for common platforms (GitHub Actions, GitLab CI, Jenkins).
 */

import { ValidationError } from '@dream_engine/core';

export type CiPlatform = 'github-actions' | 'gitlab-ci' | 'jenkins' | 'circleci';

export interface CiConfigOptions {
  platform: CiPlatform;
  /** Test command. Default 'npx bashirweb test'. */
  testCommand?: string;
  /** Build command. Default 'npx bashirweb build'. */
  buildCommand?: string;
  /** Node version. Default '20'. */
  nodeVersion?: string;
  /** Working directory. Default '.'. */
  workingDir?: string;
  /** Trigger events. */
  triggers?: ('push' | 'pull_request' | 'schedule')[];
  /** Schedule cron expression for scheduled triggers. */
  schedule?: string;
  /** Environment variables. */
  env?: Record<string, string>;
}

/**
 * Generates a CI/CD configuration for the specified platform.
 */
export function generateCiConfig(options: CiConfigOptions): string {
  switch (options.platform) {
    case 'github-actions':
      return generateGitHubActions(options);
    case 'gitlab-ci':
      return generateGitLabCi(options);
    case 'jenkins':
      return generateJenkins(options);
    case 'circleci':
      return generateCircleCI(options);
    default:
      throw new ValidationError(`Unknown CI platform: ${options.platform}`);
  }
}

function generateGitHubActions(options: CiConfigOptions): string {
  const testCmd = options.testCommand ?? 'npx bashirweb test';
  const buildCmd = options.buildCommand ?? 'npx bashirweb build';
  const nodeVersion = options.nodeVersion ?? '20';
  const triggers = options.triggers ?? ['push', 'pull_request'];

  const on = triggers.map((t) => t === 'schedule' ? `  schedule:\n    - cron: '${options.schedule ?? '0 0 * * *'}'` : `  ${t}:`).join('\n');

  const env = options.env
    ? `      env:\n${Object.entries(options.env).map(([k, v]) => `        ${k}: ${v}`).join('\n')}`
    : '';

  return `name: BashirWeb CI

${on}

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '${nodeVersion}'
          cache: 'npm'
${env ? env + '\n' : ''}      - run: npm ci
      - run: ${buildCmd}
      - run: ${testCmd}
`;
}

function generateGitLabCi(options: CiConfigOptions): string {
  const testCmd = options.testCommand ?? 'npx bashirweb test';
  const buildCmd = options.buildCommand ?? 'npx bashirweb build';
  const nodeVersion = options.nodeVersion ?? '20';

  return `stages:
  - build
  - test

build:
  stage: build
  image: node:${nodeVersion}-alpine
  script:
    - npm ci
    - ${buildCmd}
  artifacts:
    paths:
      - dist/

test:
  stage: test
  image: node:${nodeVersion}-alpine
  needs: [build]
  script:
    - ${testCmd}
`;
}

function generateJenkins(options: CiConfigOptions): string {
  const testCmd = options.testCommand ?? 'npx bashirweb test';
  const buildCmd = options.buildCommand ?? 'npx bashirweb build';
  const nodeVersion = options.nodeVersion ?? '20';

  return `pipeline {
    agent { label 'node' }

    tools {
      nodejs '${nodeVersion}'
    }

    stages {
      stage('Build') {
        steps {
          sh 'npm ci'
          sh '${buildCmd}'
        }
      }
      stage('Test') {
        steps {
          sh '${testCmd}'
        }
      }
    }

    post {
      always {
        junit 'test-results/*.xml'
      }
    }
}
`;
}

function generateCircleCI(options: CiConfigOptions): string {
  const testCmd = options.testCommand ?? 'npx bashirweb test';
  const buildCmd = options.buildCommand ?? 'npx bashirweb build';
  const nodeVersion = options.nodeVersion ?? '20';

  return `version: 2.1

orbs:
  node: circleci/node@5.10.0

jobs:
  build-and-test:
    docker:
      - image: cimg/node:${nodeVersion}.0
    steps:
      - checkout
      - node/install-packages
      - run: ${buildCmd}
      - run: ${testCmd}
      - node/save-cache

workflows:
  version: 2
  build-test:
    jobs:
      - build-and-test
`;
}

/**
 * Generates a summary of recommended CI/CD settings.
 */
export function getCiRecommendations(platform: CiPlatform): string[] {
  const recommendations: string[] = [
    `Use Node.js 20+ for ${platform}.`,
    'Cache node_modules between builds for faster CI.',
    'Run tests in parallel when possible.',
    'Upload test results as artifacts for debugging.',
    'Set up a scheduled run for nightly full test suites.',
    'Use matrix builds to test across multiple browsers.',
  ];

  if (platform === 'github-actions') {
    recommendations.push('Use actions/cache to speed up dependency installation.', 'Use concurrent-map to parallelize test files.');
  } else if (platform === 'gitlab-ci') {
    recommendations.push('Use GitLab cache for node_modules.', 'Use parallel: matrix for multi-browser testing.');
  } else if (platform === 'jenkins') {
    recommendations.push('Configure a shared workspace for build artifacts.', 'Use Jenkins pipeline shared libraries for reusable logic.');
  }

  return recommendations;
}

export { ValidationError };
