module.exports = {
  testEnvironment: 'node',
  moduleNameMapper: {
    '^@actions/core$': '<rootDir>/test-stubs/actions-core.js',
    '^@actions/github$': '<rootDir>/test-stubs/actions-github.js'
  },
  testMatch: ['**/__tests__/**/*.test.js'],
  collectCoverage: false,
  coverageReporters: ['text', 'lcov'],
  coverageDirectory: 'coverage',
  collectCoverageFrom: [
    '*.js',
    '!dist/**',
    '!node_modules/**'
  ],
};
