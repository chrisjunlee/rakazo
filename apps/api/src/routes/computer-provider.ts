import {
  createComputerMachine,
  deleteComputerMachine,
  getComputerMachine,
  listComputerMachines,
  setDefaultComputerMachine,
  testComputerMachine,
  updateComputerMachine,
} from "../computers/computer-machines.js";
import {
  beginAccountComputerSignIn,
  completeAccountComputerSignIn,
  getAccountComputerSettings,
  getComputerProviderSettings,
  updateAccountComputerSettings,
  updateComputerProviderSettings,
} from "../computers/computer-provider-config.js";
import type { RouterContext } from "./context.js";

export function computerProviderRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    computerProvider: {
      get: authed.computerProvider.get.handler(({ context }) =>
        getComputerProviderSettings(deps, context.actor),
      ),
      update: authed.computerProvider.update.handler(({ context, input }) =>
        updateComputerProviderSettings(deps, context.actor, input),
      ),
      account: {
        get: authed.computerProvider.account.get.handler(({ context }) =>
          getAccountComputerSettings(deps, context.actor),
        ),
        update: authed.computerProvider.account.update.handler(({ context, input }) =>
          updateAccountComputerSettings(deps, context.actor, input),
        ),
        signIn: {
          begin: authed.computerProvider.account.signIn.begin.handler(({ context, input }) =>
            beginAccountComputerSignIn(deps, context.actor, input.provider),
          ),
          complete: authed.computerProvider.account.signIn.complete.handler(({ context, input }) =>
            completeAccountComputerSignIn(deps, context.actor, input),
          ),
        },
      },
    },
    computerMachines: {
      list: authed.computerMachines.list.handler(({ context }) =>
        listComputerMachines(deps, context.actor),
      ),
      get: authed.computerMachines.get.handler(({ context, input }) =>
        getComputerMachine(deps, context.actor, input.id),
      ),
      test: authed.computerMachines.test.handler(({ context, input }) =>
        testComputerMachine(deps, context.actor, input),
      ),
      create: authed.computerMachines.create.handler(({ context, input }) =>
        createComputerMachine(deps, context.actor, input),
      ),
      update: authed.computerMachines.update.handler(({ context, input }) =>
        updateComputerMachine(deps, context.actor, input),
      ),
      setDefault: authed.computerMachines.setDefault.handler(({ context, input }) =>
        setDefaultComputerMachine(deps, context.actor, input),
      ),
      delete: authed.computerMachines.delete.handler(({ context, input }) =>
        deleteComputerMachine(deps, context.actor, input),
      ),
    },
  };
}
