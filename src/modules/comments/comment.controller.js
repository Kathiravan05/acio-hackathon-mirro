/**
 * HTTP controllers for M5 threaded board comments.
 * @module modules/comments/comment.controller
 */
import {
  getBoardComments,
  createBoardComment,
  editBoardComment,
  resolveBoardComment,
  deleteBoardComment,
} from './comment.service.js';

export async function listCommentsController(req, res) {
  const { status, body } = await getBoardComments(req.params.boardId);
  res.status(status).json(body);
}

export async function createCommentController(req, res) {
  const { status, body } = await createBoardComment(req.params.boardId, req.user, req.body);
  res.status(status).json(body);
}

export async function editCommentController(req, res) {
  const { status, body } = await editBoardComment(
    req.params.boardId,
    req.params.commentId,
    req.user,
    req.boardRole,
    req.body,
  );
  res.status(status).json(body);
}

export async function resolveCommentController(req, res) {
  const { status, body } = await resolveBoardComment(
    req.params.boardId,
    req.params.commentId,
    req.user,
    req.body?.resolved !== undefined ? req.body.resolved : true,
  );
  res.status(status).json(body);
}

export async function deleteCommentController(req, res) {
  const { status, body } = await deleteBoardComment(
    req.params.boardId,
    req.params.commentId,
    req.user,
    req.boardRole,
  );
  res.status(status).json(body);
}
