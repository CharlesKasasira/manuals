import { Controller, Get, Param } from "@nestjs/common";
import { Role } from "@prisma/client";
import { CurrentUser } from "../common/current-user.decorator";
import { workingWhere } from "../manuals/manual-access";
import { ManualsService } from "../manuals/manuals.service";
import { Roles } from "../common/roles.decorator";
import { PrismaService } from "../prisma/prisma.service";

@Controller()
export class GovernanceController {
  constructor(private readonly prisma: PrismaService, private readonly manuals: ManualsService) {}

  @Roles(Role.manager, Role.admin)
  @Get("reviews")
  async reviews(@CurrentUser() user: { id: string; role: Role }) {
    const pending = await this.prisma.manual.findMany({
      where: {
        deletedAt: null, status: "in_review", reviewState: "pending",
        ...workingWhere(user, ["review"])
      },
      select: {
        id: true, title: true, slug: true,
        reviews: {
          where: { decision: "submitted" }, orderBy: { createdAt: "desc" }, take: 1,
          include: { requestedBy: { select: { id: true, name: true } } }
        }
      },
      orderBy: { updatedAt: "desc" }
    });
    return { data: pending.flatMap(({ reviews, ...manual }) => reviews.filter(review => process.env.REQUIRE_INDEPENDENT_REVIEW !== "true" || review.requestedById !== user.id).map(review => ({ ...review, manual }))) };
  }

  @Roles(Role.admin)
  @Get("audit-logs")
  async auditLogs() {
    return {
      data: await this.prisma.auditLog.findMany({
        include: { actor: { select: { id: true, name: true, email: true, role: true } } },
        orderBy: { createdAt: "desc" },
        take: 200
      })
    };
  }

  @Get("analytics/manuals/:id")
  async manualAnalytics(@CurrentUser() user: { id: string; role: Role } | null, @Param("id") id: string) {
    const { title, viewCount, version, status } = await this.manuals.forViewer(user, { id });
    const manual = { id, title, viewCount, version, status };
    const [feedbackTotal, helpful, bookmarks, follows] = await Promise.all([
      this.prisma.feedback.count({ where: { manualId: id } }),
      this.prisma.feedback.count({ where: { manualId: id, isHelpful: true } }),
      this.prisma.bookmark.count({ where: { manualId: id } }),
      this.prisma.follow.count({ where: { manualId: id } })
    ]);
    return { data: { manual, feedbackTotal, helpful, bookmarks, follows } };
  }
}
