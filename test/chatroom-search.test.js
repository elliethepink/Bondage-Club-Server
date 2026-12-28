import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startIntegrationServer } from "./helpers/integration.js";

describe("chat room search messages", () => {
	let context;
	let searcher;
	let searcherAccount;

	beforeAll(async () => {
		context = await startIntegrationServer();
		searcher = await context.connectClient();
		searcherAccount = await context.createAccount(
			searcher,
			"SEARCHER",
			"Searcher",
			"searcher@example.com"
		);

		const rooms = [
			{ owner: "PUBLIC", name: "Search Public", game: "" },
			{ owner: "GAME", name: "Search Game", game: "LARP" },
			{ owner: "PRIVATE", name: "Search Private", visibility: ["Admin"] },
			{ owner: "LOCKED", name: "Search Locked", access: ["Admin"] },
			{ owner: "BANNED", name: "Search Banned", ban: [searcherAccount.MemberNumber] },
			{ owner: "FULL", name: "Search Full", limit: 2 }
		];

		for (const room of rooms) {
			const client = await context.connectClient();
			const account = await context.createAccount(
				client,
				room.owner,
				`${room.owner} Owner`,
				`${room.owner.toLowerCase()}@example.com`
			);
			expect(await context.emitAndWait(client, "ChatRoomCreate", "ChatRoomCreateResponse", {
				Name: room.name,
				Description: `${room.name} description`,
				Background: "",
				Language: "EN",
				Visibility: room.visibility ?? ["All"],
				Access: room.access ?? ["All"],
				Admin: [account.MemberNumber],
				Ban: room.ban ?? [],
				Limit: room.limit ?? 10,
				Game: room.game ?? ""
			})).toBe("ChatRoomCreated");
		}

		const filler = await context.connectClient();
		await context.createAccount(filler, "FILLER", "Filler", "filler@example.com");
		expect(await context.emitAndWait(filler, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Search Full"
		})).toBe("JoinedRoom");
	}, 20_000);

	afterAll(async () => {
		if (context) await context.close();
	});

	it("returns no rooms when the query does not match", async () => {
		const result = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "No Such Room", Space: [""], FullRooms: true, ShowLocked: true }
		);
		expect(result).toEqual([]);
	});

	it("filters public rooms by full rooms, locks, bans, and games", async () => {
		const publicRooms = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "", Space: "" }
		);
		const publicNames = publicRooms.map(room => room.Name);
		expect(publicNames).toContain("Search Public");
		expect(publicNames).not.toContain("Search Full");
		expect(publicNames).not.toContain("Search Locked");
		expect(publicNames).not.toContain("Search Private");
		expect(publicNames).not.toContain("Search Banned");

		const allRooms = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "", Space: "", FullRooms: true, ShowLocked: true }
		);
		const allNames = allRooms.map(room => room.Name);
		expect(allNames).toContain("Search Full");
		expect(allNames).toContain("Search Locked");
		expect(allNames).not.toContain("Search Banned");

		const games = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "", Space: "", Game: "LARP" }
		);
		expect(games.map(room => room.Name)).toEqual(["Search Game"]);
	});

	it("finds room names case-insensitively and reveals private rooms only by full name", async () => {
		const publicRoom = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "SEARCH PUB", Space: "" }
		);
		expect(publicRoom.map(room => room.Name)).toEqual(["Search Public"]);

		const partialPrivate = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "SEARCH PRIV", Space: "" }
		);
		expect(partialPrivate).toEqual([]);

		const exactPrivate = await context.emitAndWait(
			searcher,
			"ChatRoomSearch",
			"ChatRoomSearchResult",
			{ Query: "SEARCH PRIVATE", Space: "" }
		);
		expect(exactPrivate.map(room => room.Name)).toEqual(["Search Private"]);
	});
});
