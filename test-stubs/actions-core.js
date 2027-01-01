// Jest cannot load the ES-module-only package; tests fake it anyway
module.exports = {
  getInput: () => '',
  setOutput: () => {},
  setFailed: () => {},
  info: () => {},
  debug: () => {},
  warning: () => {},
  error: () => {}
};
