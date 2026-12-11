-- The icon every install of this deployment wears. Null picks one from the address it is served
-- from, so an operator who never chooses still gets a different icon per instance. Additive.
ALTER TABLE "deployment_settings" ADD COLUMN "appIcon" TEXT;
