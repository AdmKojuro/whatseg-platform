import { Router, Request, Response, NextFunction } from 'express'
import bcrypt from 'bcryptjs'
import { authMiddleware, requireRole } from '../../shared/middleware/auth.middleware'
import { prisma } from '../../shared/config/prisma'

const router = Router()

// POST /ext/admins/:id/change-password
// Requires SUPERADMIN role. Hashes the new password and updates admins.password_hash.
router.post(
  '/:id/change-password',
  authMiddleware,
  requireRole('SUPERADMIN'),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { id } = req.params
      const { password } = req.body

      if (!password || typeof password !== 'string' || password.length < 6) {
        res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' })
        return
      }

      const rows: any[] = await prisma.$queryRaw`
        SELECT id FROM admins WHERE id = ${id} LIMIT 1
      `
      if (!rows[0]) {
        res.status(404).json({ error: 'Administrador no encontrado' })
        return
      }

      const hash = await bcrypt.hash(password, 10)
      await prisma.$executeRaw`
        UPDATE admins SET password_hash = ${hash}, updated_at = NOW() WHERE id = ${id}
      `

      res.json({ ok: true })
    } catch (e: any) {
      console.error('[admins] change-password error:', e?.message)
      next(e)
    }
  }
)

export default router
