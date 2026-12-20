import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room administration messages", () => {
	let context;
	let alice;
	let bob;
	let aliceAccount;
	let bobAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		alice = await context.connectClient();
		aliceAccount = await context.createAccount(alice, "ALICE", "Alice", "alice@example.com");
		bob = await context.connectClient();
		bobAccount = await context.createAccount(bob, "BOB", "Bob", "bob@example.com");
		await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Room for integration tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		});
		const joined = waitFor(bob, "ChatRoomSearchResponse");
		bob.emit("ChatRoomJoin", { Name: "Integration Room" });
		await joined;
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("updates room settings and promotes a member", async () => {
		const update = waitFor(alice, "ChatRoomUpdateResponse");
		const properties = waitFor(bob, "ChatRoomSyncRoomProperties", room => room.Name === "Updated Room");
		alice.emit("ChatRoomAdmin", {
			MemberNumber: bobAccount.MemberNumber,
			Action: "Update",
			Room: {
				Name: "Updated Room",
				Description: "Updated by the room admin",
				Background: "",
				Admin: [aliceAccount.MemberNumber],
				Ban: [],
				Whitelist: [],
				Limit: 10,
				Language: "EN",
				Visibility: ["All"],
				Access: ["All"],
				BlockCategory: []
			}
		});
		expect(await update).toBe("Updated");
		expect((await properties).Name).toBe("Updated Room");

		const promoteSync = waitFor(bob, "ChatRoomSyncRoomProperties", room => room.Admin.includes(bobAccount.MemberNumber));
		alice.emit("ChatRoomAdmin", { MemberNumber: bobAccount.MemberNumber, Action: "Promote" });
		expect((await promoteSync).Admin).toContain(bobAccount.MemberNumber);
	});

	it("searches for the updated room and leaves it", async () => {
		const result = await context.emitAndWait(alice, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "UPDATED ROOM",
			Space: [""]
		});
		expect(result.some(room => room.Name === "Updated Room")).toBe(true);

		const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
		bob.emit("ChatRoomLeave", "");
		expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
	});
});
