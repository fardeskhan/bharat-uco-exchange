import { Controller, Get } from '@nestjs/common';
import { Auth, Req, Staff } from '../../platform/decorators';
import type { AppRequest, AuthContext } from '../../platform/request';

// /admin/* requires an active platform role and a 2FA-verified session (§13.1, §16.6).
// The maker-checker endpoints (§13.12) are added with the admin_actions milestone.
@Controller('admin')
export class AdminController {
  @Get('me') @Staff()
  me(@Auth() auth: AuthContext, @Req() req: AppRequest) {
    return { user_id: auth.userId, roles: req.staff!.roles, permissions: [...req.staff!.permissions].sort() };
  }
}
