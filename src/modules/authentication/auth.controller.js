/**
 * Authentication HTTP controllers.
 * @module modules/authentication/auth.controller
 */
import {
  signupUser,
  loginUser,
  logoutUser,
  getCurrentSessionProfile,
} from './auth.service.js';

export async function signupController(req, res) {
  const { status, body } = await signupUser(req.body);
  res.status(status).json(body);
}

export async function loginController(req, res) {
  const { status, body } = await loginUser(req.body);
  res.status(status).json(body);
}

export async function logoutController(req, res) {
  const { status, body } = await logoutUser(req);
  res.status(status).json(body);
}

export async function meController(req, res) {
  const profile = await getCurrentSessionProfile(req.user);
  res.json(profile);
}
