const jwt = require('jsonwebtoken');
const loggedUser = require('../models/User');
const cognito = require('../utils/cognito');
const { resolveStaff } = require('../utils/staffAuth');
const { ALL_PERMISSIONS } = require('../utils/permissions');

module.exports = (connection) => {
    const User = loggedUser(connection);

    const tokenExtractor = (request, response, next) => {
        const authorization = request.get('Authorization');
        if (authorization && authorization.startsWith('Bearer ')) {
            request.token = authorization.replace('Bearer ', '');
        } else {
            request.token = null;
        }
        next();
    };
    
    const userExtractor = async (request, response, next) => {
        const token = request.token;

        // New dashboard login: Amazon Cognito (password + MFA). Permissions come
        // from the person's role in the staff database.
        if (token && cognito.looksLikeCognitoToken(token)) {
            let claims;
            try {
                claims = await cognito.verifyAccessToken(token);
            } catch (error) {
                // Never log the token itself — only why it was refused.
                console.error('Cognito token rejected:', error.name, error.message);
                return response.status(401).json({ error: 'token invalid' });
            }
            try {
                const result = await resolveStaff(claims);
                if (result.error) return response.status(result.status).json({ error: result.error });
                const { staff, permissions } = result;
                request.staff = staff;
                request.permissions = permissions;
                request.authSource = 'cognito';
                request.user = {
                    id: staff._id.toString(),
                    email: staff.email,
                    firstName: staff.firstName,
                    lastName: staff.lastName,
                    role: staff.role?.name,
                };
                return next();
            } catch (error) {
                console.error('Staff lookup error:', error.message);
                return response.status(500).json({ error: 'Could not check access' });
            }
        }

        // Old dashboard login (email + password JWT). Keeps full access, as
        // before, until LEGACY_LOGIN_ENABLED=false switches it off.
        // A token that is clearly from Cognito but didn't match our settings
        // (e.g. COGNITO_* env missing) — say so in the logs instead of failing silently.
        if (token && token.split('.').length === 3) {
            try {
                const p = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
                if (typeof p.iss === 'string' && p.iss.includes('cognito-idp')) {
                    console.error('Cognito token refused: server Cognito settings do not match token issuer', { configured: cognito.isConfigured(), tokenIssuer: p.iss });
                    return response.status(401).json({ error: 'token invalid' });
                }
            } catch { /* not a JWT we can read — fall through to the old login check */ }
        }

        if (token && process.env.LEGACY_LOGIN_ENABLED === 'false') {
            return response.status(401).json({ error: 'Please sign in again with the new login.' });
        }

        if (token) {
            request.permissions = ALL_PERMISSIONS;
            request.authSource = 'legacy';
            try {
                const decodedToken = jwt.verify(token, process.env.JWT_SECRET);
                if (!decodedToken.id) {
                    return response.status(401).json({ error: 'token invalid' });
                }
                request.user = await User.findById(decodedToken.id);
                if (!request.user) {
                    return response.status(404).json({ error: 'User not found' });
                }
            } catch (error) {
                console.error('Token verification error:', error.message);
                return response.status(401).json({ error: 'token invalid' });
            }
        } else {
            return response.status(401).json({ error: 'token missing' });
        }
    
        next();
    };
    

    const unknownEndpoint = (request, response) => {
        response.status(404).send({ error: 'Unknown endpoint' });
    };

    return {
        tokenExtractor,
        userExtractor,
        unknownEndpoint
    };
};


