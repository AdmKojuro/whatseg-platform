import { Router } from 'express'
import type { Request, Response, NextFunction } from 'express'
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware'
import { prisma } from '../../shared/config/prisma'

const router = Router()

/**
 * DELETE /ext/jefes/:id
 * Cascade-deletes a jefe: clears notificaciones_jefes (which the main backend
 * does not clean up), then deletes the jefe record.
 * jefes_comunidades is handled by ON DELETE CASCADE on the FK.
 * activaciones.jefe_id is handled by ON DELETE SET NULL on the FK.
 */
router.delete('/:id', authMiddleware, requireRole('SUPERADMIN', 'ADMIN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params

    await prisma.$executeRawUnsafe(
      `DELETE FROM notificaciones_jefes WHERE jefe_id::text = $1`,
      id
    )

    await prisma.$executeRawUnsafe(
      `DELETE FROM jefes WHERE id::text = $1`,
      id
    )

    res.status(204).send()
  } catch (err) { next(err) }
})

export default router
