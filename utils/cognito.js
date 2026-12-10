// Amazon Cognito: verify dashboard sign-ins, and manage staff accounts.
//
// Env: COGNITO_USER_POOL_ID, COGNITO_CLIENT_ID, COGNITO_REGION (default us-east-1).
// Managing accounts (invite/disable/enable) needs the App Runner instance role
// to allow cognito-idp:AdminCreateUser, AdminDisableUser, AdminEnableUser,
// AdminUserGlobalSignOut and AdminGetUser on this user pool.
const { CognitoJwtVerifier } = require('aws-jwt-verify');
const {
  CognitoIdentityProviderClient,
  AdminCreateUserCommand,
  AdminDisableUserCommand,
  AdminEnableUserCommand,
  AdminUserGlobalSignOutCommand,
  AdminGetUserCommand,
} = require('@aws-sdk/client-cognito-identity-provider');
const { fromHttp } = require('@aws-sdk/credential-provider-http');

const poolId = () => process.env.COGNITO_USER_POOL_ID;
const region = () => process.env.COGNITO_REGION || 'us-east-1';
const isConfigured = () => !!(process.env.COGNITO_USER_POOL_ID && process.env.COGNITO_CLIENT_ID);

let verifier = null;
function getVerifier() {
  if (!verifier) {
    verifier = CognitoJwtVerifier.create({
      userPoolId: poolId(),
      clientId: process.env.COGNITO_CLIENT_ID,
      tokenUse: 'access',
    });
  }
  return verifier;
}

/** True if the token was issued by our Cognito pool (cheap check, no verification). */
function looksLikeCognitoToken(token) {
  if (!isConfigured() || typeof token !== 'string') return false;
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return payload.iss === `https://cognito-idp.${region()}.amazonaws.com/${poolId()}`;
  } catch {
    return false;
  }
}

/** Verify signature, expiry, issuer, client and token use. Throws if invalid. */
async function verifyAccessToken(token) {
  return getVerifier().verify(token);
}

let client = null;
// Use the App Runner instance role's short-lived credentials. The default AWS
// credential chain would pick AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY first
// (the S3 upload IAM user), which must not be given Cognito permissions.
// Locally (no container credentials), fall back to the default chain.
function idp() {
  if (client) return client;
  const onAppRunner = !!(process.env.AWS_CONTAINER_CREDENTIALS_FULL_URI || process.env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI);
  console.log(`[cognito] admin API credentials: ${onAppRunner ? 'instance role' : 'default chain (no instance role detected)'}`);
  client = new CognitoIdentityProviderClient({
    region: region(),
    ...(onAppRunner ? { credentials: fromHttp({}) } : {}),
  });
  return client;
}
const attr = (attrs, name) => (attrs || []).find((a) => a.Name === name)?.Value || null;

/** Create a Cognito user and email them a temporary password. Returns their sub. */
async function inviteUser(email) {
  const out = await idp().send(new AdminCreateUserCommand({
    UserPoolId: poolId(),
    Username: email,
    UserAttributes: [
      { Name: 'email', Value: email },
      { Name: 'email_verified', Value: 'true' },
    ],
    DesiredDeliveryMediums: ['EMAIL'],
  }));
  return attr(out.User?.Attributes, 'sub');
}

async function getUserEmail(sub) {
  const out = await idp().send(new AdminGetUserCommand({ UserPoolId: poolId(), Username: sub }));
  return { email: attr(out.UserAttributes, 'email'), verified: attr(out.UserAttributes, 'email_verified') === 'true' };
}

/** Block sign-in and end existing sessions. */
async function disableUser(sub) {
  await idp().send(new AdminDisableUserCommand({ UserPoolId: poolId(), Username: sub }));
  await idp().send(new AdminUserGlobalSignOutCommand({ UserPoolId: poolId(), Username: sub }));
}

async function enableUser(sub) {
  await idp().send(new AdminEnableUserCommand({ UserPoolId: poolId(), Username: sub }));
}

module.exports = {
  isConfigured, looksLikeCognitoToken, verifyAccessToken, getVerifier,
  inviteUser, getUserEmail, disableUser, enableUser,
};
