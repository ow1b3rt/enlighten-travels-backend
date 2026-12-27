import { eq, and } from "drizzle-orm";
import {
  packages,
  packageDestinations,
  packageDays,
  packageGallery,
} from "#/db/schema/index.js";
import * as s from "#/common/feature/common.services.js";
import HttpError from "#/common/errors/HttpError.js";
import { StatusCodes } from "http-status-codes";
import { diffIds } from "#/common/utils/diffid.js";
import {
  paginateAndSearch,
  resolveOrderBy,
} from "#/common/utils/queryhelper.js";
import {
  buildPackagesSource,
  buildPackagesWhere,
} from "./packages.repository.js";

export async function getPackagesListService(query) {
  const source = buildPackagesSource();
  const where = buildPackagesWhere(source, query);
  const orderBy = resolveOrderBy(query.orderBy, source.columns);

  return paginateAndSearch(source, {
    query: query.search,
    searchFields: [packages.title, packages.description],
    where,
    orderBy,
    page: query.page,
    pageSize: query.limit,
  });
}

//===========================================================================================================

export async function createPackageDestinationsService(pkg, data, tx) {
  const items = [];
  if (!data.destinations || data.destinations.length === 0) {
    return items;
  }

  for (const [index, dest] of data.destinations.entries()) {
    const item = await s.commonCreateService(
      packageDestinations,
      {
        packageId: pkg.id,
        destinationId: dest.destinationId,
        destinationOrder: dest.order ?? index,
      },
      tx,
    );

    if (!item) {
      throw new HttpError(
        "Failed to create package destination",
        StatusCodes.BAD_REQUEST,
      );
    }

    items.push(item);
  }

  return items;
}

//===========================================================================================================

export async function createPackageDaysService(pkg, data, tx) {
  const items = [];
  if (!data.days || data.days.length === 0) {
    return items;
  }

  for (const day of data.days) {
    const item = await s.commonCreateService(
      packageDays,
      {
        packageId: pkg.id,
        day: day.dayNumber,
        title: day.title,
        description: day.description,
      },
      tx,
    );

    if (!item) {
      throw new HttpError(
        "Failed to create package day",
        StatusCodes.BAD_REQUEST,
      );
    }

    items.push(item);
  }

  return items;
}

//===========================================================================================================

export async function createPackageGalleryService(req, pkg, data, tx) {
  let galleryItems = [];
  if (!data.gallery || data.gallery.length === 0) {
    return galleryItems;
  }

  for (const mediaId of data.gallery || []) {
    const galleryItem = await s.commonCreateService(
      packageGallery,
      {
        packageId: pkg.id,
        mediaId: mediaId,
      },
      tx,
    );

    if (!galleryItem) {
      throw new HttpError(
        "Failed to create package gallery item",
        StatusCodes.BAD_REQUEST,
      );
    }

    galleryItems.push(galleryItem.mediaId);
  }

  return galleryItems;
}

//===========================================================================================================

export async function updatePackageDestinationsService(req, data, tx) {
  if (!data.destinations) {
    return {}; // field not sent — leave existing rows untouched
  }

  const existing = await tx
    .select({
      id: packageDestinations.id,
      destinationId: packageDestinations.destinationId,
      order: packageDestinations.destinationOrder,
    })
    .from(packageDestinations)
    .where(eq(packageDestinations.packageId, req.params.id))
    .orderBy(packageDestinations.destinationOrder, packageDestinations.id);

  // Reconcile by row occurrence so the same destinationId can appear multiple
  // times while removing/reordering one occurrence doesn't delete the others.
  const byDestination = new Map();
  for (const row of existing) {
    if (!byDestination.has(row.destinationId)) {
      byDestination.set(row.destinationId, []);
    }
    byDestination.get(row.destinationId).push(row);
  }

  const unused = new Set(existing.map((row) => row.id));
  const toAdd = [];
  const toUpdate = [];

  for (const [index, item] of data.destinations.entries()) {
    const order = item.order ?? index;
    const candidates = byDestination.get(item.destinationId) ?? [];
    const match =
      candidates.find((row) => unused.has(row.id) && row.order === order) ??
      candidates.find((row) => unused.has(row.id));

    if (match) {
      unused.delete(match.id);
      if (match.order !== order) {
        toUpdate.push({ id: match.id, order });
      }
    } else {
      toAdd.push({ destinationId: item.destinationId, order });
    }
  }

  const toRemove = existing.filter((row) => unused.has(row.id));

  for (const item of toRemove) {
    await tx
      .delete(packageDestinations)
      .where(
        and(
          eq(packageDestinations.packageId, req.params.id),
          eq(packageDestinations.id, item.id),
        ),
      );
  }

  for (const item of toAdd) {
    await s.commonCreateService(
      packageDestinations,
      {
        packageId: req.params.id,
        destinationId: item.destinationId,
        destinationOrder: item.order,
      },
      tx,
    );
  }

  for (const item of toUpdate) {
    await tx
      .update(packageDestinations)
      .set({ destinationOrder: item.order })
      .where(
        and(
          eq(packageDestinations.packageId, req.params.id),
          eq(packageDestinations.id, item.id),
        ),
      );
  }

  return {
    remove: toRemove.map((item) => item.destinationId),
    add: toAdd.map((item) => item.destinationId),
    updated: toUpdate.map((item) => item.destinationId),
  };
}

//===========================================================================================================

export async function updatePackageDaysService(req, data, tx) {
  if (!data.days) {
    return {}; // field not sent — leave existing rows untouched
  }

  const existing = await tx
    .select({
      day: packageDays.day,
      title: packageDays.title,
      description: packageDays.description,
    })
    .from(packageDays)
    .where(eq(packageDays.packageId, req.params.id));

  const { remove, add, update } = diffIds(existing, data.days, {
    getId: (item) => item.dayNumber ?? item.day, // incoming items use dayNumber, existing rows use day
    isEqual: (oldItem, newItem) =>
      newItem.title === oldItem.title &&
      (newItem.description ?? null) === (oldItem.description ?? null),
  });

  for (const item of remove) {
    await tx
      .delete(packageDays)
      .where(
        and(
          eq(packageDays.packageId, req.params.id),
          eq(packageDays.day, item.day),
        ),
      );
  }

  for (const item of add) {
    await s.commonCreateService(
      packageDays,
      {
        packageId: req.params.id,
        day: item.dayNumber,
        title: item.title,
        description: item.description,
      },
      tx,
    );
  }

  for (const item of update) {
    await tx
      .update(packageDays)
      .set({ title: item.title, description: item.description })
      .where(
        and(
          eq(packageDays.packageId, req.params.id),
          eq(packageDays.day, item.dayNumber),
        ),
      );
  }

  return {
    remove: remove.map((item) => item.day),
    add: add.map((item) => item.dayNumber),
    updated: update.map((item) => item.dayNumber),
  };
}

//===========================================================================================================

export async function updatePackageGalleryService(req, data, tx) {
  let galleryUpdateResult = {};

  if (data.gallery) {
    const existingGalleryItems = await tx
      .select({ mediaId: packageGallery.mediaId })
      .from(packageGallery)
      .where(eq(packageGallery.packageId, req.params.id));

    const mediaIds = existingGalleryItems.map((item) => item.mediaId);
    const { remove, add } = diffIds(mediaIds, data.gallery);

    for (const id of remove) {
      await tx
        .delete(packageGallery)
        .where(
          and(
            eq(packageGallery.packageId, req.params.id),
            eq(packageGallery.mediaId, id),
          ),
        );
    }

    for (const id of add) {
      await s.commonCreateService(
        packageGallery,
        {
          packageId: req.params.id,
          mediaId: id,
        },
        tx,
      );
    }

    galleryUpdateResult = { remove, add };
  }

  return galleryUpdateResult;
}
