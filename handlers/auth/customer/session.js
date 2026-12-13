const { customerSession } = require('../../../lib/customer-auth-handlers');
const { guardMethod, setCachePolicy } = require('../../../lib/http');

module.exports = function sessionHandler(req, res) {
  // Nome, e-mail e uid da conta: nada de cache de disco no navegador (B3).
  setCachePolicy(res, 'sensitive');
  if (guardMethod(req, res, ['GET'])) return;
  return customerSession(req, res);
};
