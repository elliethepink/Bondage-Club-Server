import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

describe("chat room and character messages", () => {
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
		alice.emit("AccountUpdate", {
			ArousalSettings: { OrgasmTimer: 0, OrgasmCount: 0, Progress: 0, ProgressTimer: 0 }
		});
		const roomSync = waitFor(alice, "ChatRoomSync");
		expect(await context.emitAndWait(alice, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Integration Room",
			Description: "Room for integration tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [aliceAccount.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");
		expect((await roomSync).Name).toBe("Integration Room");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	it("searches and joins a room, then emits character and game updates", async () => {
		const search = await context.emitAndWait(bob, "ChatRoomSearch", "ChatRoomSearchResult", {
			Query: "",
			Space: [""]
		});
		expect(search.some(room => room.Name === "Integration Room")).toBe(true);

		const joined = waitFor(bob, "ChatRoomSearchResponse");
		const memberJoined = waitFor(alice, "ChatRoomSyncMemberJoin");
		bob.emit("ChatRoomJoin", { Name: "Integration Room" });
		expect(await joined).toBe("JoinedRoom");
		expect((await memberJoined).Character.MemberNumber).toBe(bobAccount.MemberNumber);

		const characterSync = waitFor(bob, "ChatRoomSyncCharacter", data => data.Character.MemberNumber === aliceAccount.MemberNumber);
		alice.emit("AccountUpdate", { Nickname: "Ally", Description: "Updated profile" });
		expect((await characterSync).Character.Nickname).toBe("Ally");

		expect(await context.emitAndWait(alice, "ChatRoomAllowItem", "ChatRoomAllowItem", {
			MemberNumber: bobAccount.MemberNumber
		})).toEqual({ MemberNumber: bobAccount.MemberNumber, AllowItem: true });

		const chatMessage = waitFor(bob, "ChatRoomMessage", message => message.Content === "Hello room");
		alice.emit("ChatRoomChat", { Content: "  Hello room  ", Type: "Chat" });
		expect((await chatMessage).Sender).toBe(aliceAccount.MemberNumber);

		const gamePacket = waitFor(bob, "ChatRoomGameResponse");
		alice.emit("ChatRoomGame", { Action: "test", Value: 7 });
		expect((await gamePacket).Data).toEqual({ Action: "test", Value: 7 });

		const characterUpdate = waitFor(bob, "ChatRoomSyncSingle");
		alice.emit("ChatRoomCharacterUpdate", {
			ID: bobAccount.OnlineID,
			Appearance: [],
			ActivePose: ["Kneel"]
		});
		expect((await characterUpdate).Character.Appearance).toEqual([]);

		const expression = waitFor(bob, "ChatRoomSyncExpression");
		alice.emit("ChatRoomCharacterExpressionUpdate", { Name: "Happy", Group: "Emotions" });
		expect((await expression).Group).toBe("Emotions");

		const mapData = { Pos: { X: 4, Y: 2 }, PrivateState: {} };
		const mapSync = waitFor(bob, "ChatRoomSyncMapData");
		alice.emit("ChatRoomCharacterMapDataUpdate", mapData);
		expect((await mapSync).MapData).toEqual(mapData);

		const pose = waitFor(bob, "ChatRoomSyncPose");
		alice.emit("ChatRoomCharacterPoseUpdate", { Pose: ["Kneel", 1] });
		expect((await pose).Pose).toEqual(["Kneel"]);

		const arousal = waitFor(bob, "ChatRoomSyncArousal");
		alice.emit("ChatRoomCharacterArousalUpdate", {
			OrgasmTimer: 1,
			OrgasmCount: 2,
			Progress: 3,
			ProgressTimer: 4
		});
		expect((await arousal).Progress).toBe(3);

		const item = waitFor(bob, "ChatRoomSyncItem");
		alice.emit("ChatRoomCharacterItemUpdate", {
			Target: bobAccount.MemberNumber,
			Group: "ItemArms",
			Name: "Cuffs"
		});
		expect((await item).Item.Name).toBe("Cuffs");
	});

	it("leaves a room and removes the member from its active roster", async () => {
		const leaveSync = waitFor(alice, "ChatRoomSyncMemberLeave");
		bob.emit("ChatRoomLeave", "");
		expect((await leaveSync).SourceMemberNumber).toBe(bobAccount.MemberNumber);
	});
});
