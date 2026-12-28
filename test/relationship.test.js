import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { startIntegrationServer, waitFor } from "./helpers/integration.js";

const ownershipWindow = 7 * 24 * 60 * 60 * 1000;

// Payloads without a usable target member number, which the server should not reply to.
const malformedRequests = [
	["null", null],
	["an array", []],
	["empty", {}],
	["given a non-numeric member number", { MemberNumber: "bad" }]
];

describe("relationship messages", () => {
	let context;
	let alice;
	let bob;
	let userCount = 0;

	// Connects a new account and cleans it up when the current test finishes.
	async function createUser(name) {
		userCount++;
		const client = await context.connectClient();
		const accountName = `${name.toUpperCase()}${userCount}`;
		const { MemberNumber } = await context.createAccount(
			client,
			accountName,
			name,
			`${name.toLowerCase()}${userCount}@example.com`
		);
		const user = { client, accountName, MemberNumber };
		// Leaving destroys the room; the query confirms the server has done so before the next test.
		onTestFinished(async () => {
			user.client.emit("ChatRoomLeave", "");
			await roundTrip(user.client);
			user.client.disconnect();
		});
		return user;
	}

	// The server handles each client's messages in order, so a reply to this query means
	// any immediate reply to an earlier message has already arrived.
	function roundTrip(client) {
		return context.emitAndWait(client, "AccountQuery", "AccountQueryResult", { Query: "EmailStatus" });
	}

	// Logs the user in again, which reloads their account from the database.
	async function reconnect(user) {
		user.client.disconnect();
		user.client = await context.connectClient();
		const login = await context.emitAndWait(user.client, "AccountLogin", "LoginResponse", {
			AccountName: user.accountName,
			Password: "PASS123"
		});
		expect(login.MemberNumber).toBe(user.MemberNumber);
		return login;
	}

	// Relationship proposals only work between members of the same chat room.
	async function shareRoom() {
		expect(await context.emitAndWait(alice.client, "ChatRoomCreate", "ChatRoomCreateResponse", {
			Name: "Relationship Room",
			Description: "Room for relationship tests",
			Background: "",
			Language: "EN",
			Visibility: ["All"],
			Access: ["All"],
			Limit: 10,
			Admin: [alice.MemberNumber],
			Ban: []
		})).toBe("ChatRoomCreated");
		expect(await context.emitAndWait(bob.client, "ChatRoomJoin", "ChatRoomSearchResponse", {
			Name: "Relationship Room"
		})).toBe("JoinedRoom");
	}

	beforeAll(async () => {
		context = await startIntegrationServer();
	});

	beforeEach(async () => {
		alice = await createUser("Alice");
		bob = await createUser("Bob");
	});

	afterAll(async () => {
		if (context) await context.close();
	});

	describe("ownership", () => {
		beforeEach(shareRoom);

		// Alice offers Bob a trial, and Bob receives the offer.
		function offerTrial() {
			const offer = waitFor(bob.client, "ChatRoomMessage", message => message.Content === "OfferStartTrial");
			alice.client.emit("AccountOwnership", { MemberNumber: bob.MemberNumber, Action: "Propose" });
			return offer;
		}

		// Bob accepts Alice's offer and receives his new ownership details.
		function acceptTrial() {
			const start = waitFor(bob.client, "AccountOwnership", data => data.Ownership);
			bob.client.emit("AccountOwnership", { MemberNumber: alice.MemberNumber, Action: "Accept" });
			return start;
		}

		it.each(malformedRequests)("ignores a request that is %s", async (_, payload) => {
			// Record any ownership replies to Alice.
			const replies = [];
			alice.client.on("AccountOwnership", reply => replies.push(reply));

			// Send the malformed request and wait until the server has processed it.
			alice.client.emit("AccountOwnership", payload);
			await roundTrip(alice.client);

			expect(replies).toEqual([]);
		});

		it("treats a request with a non-string action as a status check", async () => {
			// The invalid action gets the same answer as sending no action, so no offer is made.
			expect(await context.emitAndWait(alice.client, "AccountOwnership", "AccountOwnership", {
				MemberNumber: bob.MemberNumber,
				Action: []
			})).toEqual({ MemberNumber: bob.MemberNumber, Result: "CanOfferStartTrial" });
		});

		it("reports that a trial can be offered", async () => {
			// A request without an action only asks what Alice is able to do.
			expect(await context.emitAndWait(alice.client, "AccountOwnership", "AccountOwnership", {
				MemberNumber: bob.MemberNumber
			})).toEqual({ MemberNumber: bob.MemberNumber, Result: "CanOfferStartTrial" });
		});

		it("sends a trial offer to the other member", async () => {
			expect((await offerTrial()).Type).toBe("ServerMessage");
		});

		it("starts a trial when the offer is accepted", async () => {
			// Set up a pending offer.
			await offerTrial();

			// Accepting it starts the trial, which is stage 0.
			expect((await acceptTrial()).Ownership).toMatchObject({ MemberNumber: alice.MemberNumber, Stage: 0 });
		});

		it("lets the owned member end a trial", async () => {
			// Set up an active trial.
			await offerTrial();
			await acceptTrial();

			// Bob can end it straight away.
			expect(await context.emitAndWait(bob.client, "AccountOwnership", "AccountOwnership", {
				MemberNumber: alice.MemberNumber,
				Action: "Break"
			})).toEqual({ ClearOwnership: true });
		});
	});

	describe("lovership", () => {
		beforeEach(shareRoom);

		// Alice asks Bob to date, and Bob receives the offer.
		function offerDating() {
			const offer = waitFor(bob.client, "ChatRoomMessage", message => message.Content === "OfferBeginDating");
			alice.client.emit("AccountLovership", { MemberNumber: bob.MemberNumber, Action: "Propose" });
			return offer;
		}

		// Bob accepts Alice's offer and receives his updated list of lovers.
		function acceptDating() {
			const started = waitFor(bob.client, "AccountLovership", data => data.Lovership);
			bob.client.emit("AccountLovership", { MemberNumber: alice.MemberNumber, Action: "Accept" });
			return started;
		}

		it.each(malformedRequests)("ignores a request that is %s", async (_, payload) => {
			// Record any lovership replies to Alice.
			const replies = [];
			alice.client.on("AccountLovership", reply => replies.push(reply));

			// Send the malformed request and wait until the server has processed it.
			alice.client.emit("AccountLovership", payload);
			await roundTrip(alice.client);

			expect(replies).toEqual([]);
		});

		it("treats a request with a non-string action as a status check", async () => {
			// The invalid action gets the same answer as sending no action, so no offer is made.
			expect(await context.emitAndWait(alice.client, "AccountLovership", "AccountLovership", {
				MemberNumber: bob.MemberNumber,
				Action: []
			})).toEqual({ MemberNumber: bob.MemberNumber, Result: "CanOfferBeginDating" });
		});

		it("reports that dating can be offered", async () => {
			// A request without an action only asks what Alice is able to do.
			expect(await context.emitAndWait(alice.client, "AccountLovership", "AccountLovership", {
				MemberNumber: bob.MemberNumber
			})).toEqual({ MemberNumber: bob.MemberNumber, Result: "CanOfferBeginDating" });
		});

		it("sends a dating offer to the other member", async () => {
			expect((await offerDating()).Type).toBe("ServerMessage");
		});

		it("reports that a dating offer can be accepted", async () => {
			// Set up a pending offer.
			await offerDating();

			// Bob asks what he is able to do. Other replies may arrive, so wait for this particular one.
			const check = waitFor(bob.client, "AccountLovership", data => data.Result === "CanBeginDating");
			bob.client.emit("AccountLovership", { MemberNumber: alice.MemberNumber });
			expect((await check).MemberNumber).toBe(alice.MemberNumber);
		});

		it("starts dating when the offer is accepted", async () => {
			// Set up a pending offer.
			await offerDating();

			// Accepting it records Alice as Bob's lover at the dating stage, which is 0.
			expect((await acceptDating()).Lovership).toMatchObject([{ MemberNumber: alice.MemberNumber, Stage: 0 }]);
		});

		it("lets a member stop dating", async () => {
			// Set up a couple who are dating.
			await offerDating();
			await acceptDating();

			// Breaking up leaves Bob with no lovers.
			const ended = waitFor(bob.client, "AccountLovership", data => data.Lovership);
			bob.client.emit("AccountLovership", { MemberNumber: alice.MemberNumber, Action: "Break" });
			expect((await ended).Lovership).toEqual([]);
		});
	});

	describe("full ownership", () => {
		// Writes a full ownership (stage 1) that began at the given time, then reloads Bob's account.
		async function makeBobFullyOwned(start) {
			await context.setAccountOwnership(bob.accountName, {
				MemberNumber: alice.MemberNumber,
				Name: "Alice",
				Stage: 1,
				Start: start
			}, "Alice");
			expect((await reconnect(bob)).Ownership.Stage).toBe(1);
		}

		it("cannot be ended within seven days", async () => {
			// Bob's full ownership has only just begun.
			await makeBobFullyOwned(Date.now());

			// He tries to end it, which the server silently refuses.
			bob.client.emit("AccountOwnership", { MemberNumber: alice.MemberNumber, Action: "Break" });
			await roundTrip(bob.client);

			// Reloading the account shows that he is still owned.
			expect((await reconnect(bob)).Ownership.Stage).toBe(1);
		});

		it("can be ended after seven days", async () => {
			// Bob's full ownership began just over seven days ago.
			await makeBobFullyOwned(Date.now() - ownershipWindow - 1);

			// This time ending it succeeds.
			expect(await context.emitAndWait(bob.client, "AccountOwnership", "AccountOwnership", {
				MemberNumber: alice.MemberNumber,
				Action: "Break"
			})).toEqual({ ClearOwnership: true });
		});
	});
});
