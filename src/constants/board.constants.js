/**
 * Domain constants shared across validation, services, controllers, and unit tests.
 * Zero external dependencies so browser and Node environments stay completely decoupled.
 */

/** Supported whiteboard object types persisted in board_objects.type. */
export const ALLOWED_TYPES = new Set([
  'sticky',
  'rect',
  'ellipse',
  'halfcircle',
  'text',
  'connector',
  'frame',
]);

/** Supported font family identifiers persisted in board_objects.font_family. */
export const ALLOWED_FONTS = new Set(['sans', 'serif', 'mono', 'rounded', 'hand']);

/** Supported horizontal text alignments ('' means use object type default). */
export const ALLOWED_TEXT_ALIGNS = new Set(['left', 'center', 'right']);

/** Supported vertical text alignments ('' means use object type default). */
export const ALLOWED_TEXT_VALIGNS = new Set(['top', 'middle', 'bottom']);

/** Roles allowed when inviting collaborators or creating share links (blocks owner escalation). */
export const ALLOWED_SHARE_ROLES = new Set(['editor', 'commenter', 'viewer']);

/**
 * Numeric ranks simplify RBAC comparisons:
 * owner (4) automatically satisfies editor (3), commenter (2), and viewer (1) requirements.
 */
export const ROLE_RANK = {
  viewer: 1,
  commenter: 2,
  editor: 3,
  owner: 4,
};

/** Default dimensions and styling applied per object type when optional fields are omitted. */
export const DEFAULT_OBJECT_STYLE = {
  sticky: { w: 220, h: 180, color: '#FEF08A', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  rect: { w: 220, h: 140, color: '#BFDBFE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  ellipse: { w: 190, h: 140, color: '#BBF7D0', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  halfcircle: { w: 200, h: 120, color: '#DDD6FE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  text: { w: 220, h: 48, color: '#0F172A', text: 'Text', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  connector: { w: 180, h: 0, color: '#334155', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  frame: { w: 520, h: 360, color: '#E2E8F0', text: 'Frame', textColor: '#475569', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
};
