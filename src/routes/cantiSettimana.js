const express = require('express');
const router = express.Router();
const CantoSettimana = require('../models/CantiSettimana');
const auth = require('../middleware/auth');
const roles = require('../middleware/roles');

// Ordine liturgico usato per riordinare i canti di ogni scaletta
const ORDINE_INDICAZIONI = [
    'Ingresso',
    'Aspersione',
    'Battesimo',
    'Atto penitenziale',
    'Kyrie',
    'Gloria',
    'Salmo',
    'Acclamazione al Vangelo',
    'Professione di fede',
    'Offertorio',
    'Santo',
    'Agnello di Dio',
    'Comunione',
    'Congedo'
];

function ordinePosizione(indicazione) {
    const i = ORDINE_INDICAZIONI.indexOf(indicazione);
    return i === -1 ? ORDINE_INDICAZIONI.length : i;
}

// GET /canti-settimana/storico/:coroId — pubblico, storico delle scalette raggruppate per domenica
// Query opzionali: ?da=YYYY-MM-DD&a=YYYY-MM-DD&limit=50
router.get('/storico/:coroId', async (req, res) => {
    try {
        const filtro = {
            coro: req.params.coroId,
            tipo: 'domenica',
            attivo: true,
            dataDomenica: { $ne: null }
        };

        if (req.query.da || req.query.a) {
            filtro.dataDomenica = { ...filtro.dataDomenica };
            if (req.query.da) filtro.dataDomenica.$gte = new Date(req.query.da);
            if (req.query.a) filtro.dataDomenica.$lte = new Date(req.query.a);
        }

        const canti = await CantoSettimana
            .find(filtro)
            .sort({ dataDomenica: -1, createdAt: 1 });

        const gruppi = new Map();
        for (const c of canti) {
            const chiave = c.dataDomenica.toISOString();
            if (!gruppi.has(chiave)) {
                gruppi.set(chiave, { dataDomenica: c.dataDomenica, canti: [] });
            }
            gruppi.get(chiave).canti.push({
                _id: c._id,
                titolo: c.titolo,
                link: c.link,
                indicazione: c.indicazione
            });
        }

        let storico = [...gruppi.values()];
        storico.forEach(scaletta => {
            scaletta.canti.sort((a, b) => ordinePosizione(a.indicazione) - ordinePosizione(b.indicazione));
        });

        const limit = parseInt(req.query.limit, 10);
        if (Number.isFinite(limit) && limit > 0) {
            storico = storico.slice(0, limit);
        }

        res.json(storico);
    } catch (err) {
        console.error('Errore storico scalette:', err);
        res.status(500).json({ message: 'Errore del server' });
    }
});

// GET /canti-settimana/:coroId — pubblico, usato dalla homepage
router.get('/:coroId', async (req, res) => {
    try {
        const canti = await CantoSettimana.find({
            coro: req.params.coroId,
            attivo: true
        }).sort({ tipo: 1, dataDomenica: 1, ordine: 1, createdAt: 1 });
        res.json(canti);
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

// POST /canti-settimana — crea (solo admin)
router.post('/', auth, roles('admin', 'direttore', 'responsabile'), async (req, res) => {
    try {
        const { coro, tipo, titolo, link, indicazione, tempoForte, dataDomenica, nome } = req.body;

        // Se non è admin, verifica che il coro sia tra i suoi
        if (req.utente.ruolo !== 'admin') {
            const coriIds = req.utente.cori.map(c => c._id.toString());
            if (!coriIds.includes(coro)) {
                return res.status(403).json({ message: 'Non puoi gestire questo coro' });
            }
        }

        // Per i canti della domenica, il nuovo canto va in fondo alla scaletta
        // di quella specifica data (l'ordine poi è modificabile a mano con
        // PUT /:id/sposta). Per gli altri tipi l'ordine non è usato.
        let ordine = 0;
        if (tipo === 'domenica' && dataDomenica) {
            const ultimo = await CantoSettimana
                .findOne({ coro, tipo: 'domenica', dataDomenica: new Date(dataDomenica), attivo: true })
                .sort({ ordine: -1 });
            ordine = ultimo ? (ultimo.ordine || 0) + 1 : 0;
        }

        const canto = new CantoSettimana({ coro, tipo, titolo, link, indicazione, tempoForte, dataDomenica, nome, ordine });
        await canto.save();
        res.status(201).json(canto);
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

// PUT /canti-settimana/:id — modifica un canto esistente (solo admin)
// Usato per correggere data, titolo, indicazione, ecc. senza doverlo ricreare.
router.put('/:id', auth, roles('admin', 'direttore', 'responsabile'), async (req, res) => {
    try {
        const canto = await CantoSettimana.findById(req.params.id);
        if (!canto) return res.status(404).json({ message: 'Canto non trovato' });

        if (req.utente.ruolo !== 'admin') {
            const coriIds = req.utente.cori.map(c => c._id.toString());
            if (!coriIds.includes(canto.coro.toString())) {
                return res.status(403).json({ message: 'Non puoi gestire questo coro' });
            }
        }

        const campiModificabili = ['titolo', 'link', 'indicazione', 'tempoForte', 'dataDomenica', 'nome'];
        for (const campo of campiModificabili) {
            if (req.body[campo] !== undefined) {
                canto[campo] = req.body[campo];
            }
        }

        await canto.save();
        res.json(canto);
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

// PUT /canti-settimana/:id/sposta — sposta un canto della domenica su/giù
// nella scaletta della sua data (solo admin). Body: { direzione: 'su' | 'giu' }
router.put('/:id/sposta', auth, roles('admin', 'direttore', 'responsabile'), async (req, res) => {
    try {
        const { direzione } = req.body;
        if (direzione !== 'su' && direzione !== 'giu') {
            return res.status(400).json({ message: 'Direzione non valida' });
        }

        const canto = await CantoSettimana.findById(req.params.id);
        if (!canto) return res.status(404).json({ message: 'Canto non trovato' });

        if (req.utente.ruolo !== 'admin') {
            const coriIds = req.utente.cori.map(c => c._id.toString());
            if (!coriIds.includes(canto.coro.toString())) {
                return res.status(403).json({ message: 'Non puoi gestire questo coro' });
            }
        }

        const scaletta = await CantoSettimana.find({
            coro: canto.coro,
            tipo: 'domenica',
            dataDomenica: canto.dataDomenica,
            attivo: true
        }).sort({ ordine: 1, createdAt: 1 });

        const pos = scaletta.findIndex(c => c._id.equals(canto._id));
        const posVicino = direzione === 'su' ? pos - 1 : pos + 1;

        if (pos === -1 || posVicino < 0 || posVicino >= scaletta.length) {
            return res.json(canto); // già in cima o in fondo: nessuna modifica
        }

        const vicino = scaletta[posVicino];
        const ordineTemp = canto.ordine;
        canto.ordine = vicino.ordine;
        vicino.ordine = ordineTemp;

        await canto.save();
        await vicino.save();

        res.json({ message: 'Ordine aggiornato' });
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

// DELETE /canti-settimana/:id — elimina (solo admin)
router.delete('/:id', auth, roles('admin', 'direttore', 'responsabile'), async (req, res) => {
    try {
        const canto = await CantoSettimana.findById(req.params.id);
        if (!canto) return res.status(404).json({ message: 'Canto non trovato' });

        if (req.utente.ruolo !== 'admin') {
            const coriIds = req.utente.cori.map(c => c._id.toString());
            if (!coriIds.includes(canto.coro.toString())) {
                return res.status(403).json({ message: 'Non puoi gestire questo coro' });
            }
        }

        // Soft delete: non cancelliamo più, segniamo come non attivo
        canto.attivo = false;
        await canto.save();

        res.json({ message: 'Canto rimosso' });
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

// DELETE /canti-settimana/coro/:coroId/tipo/:tipo — svuota una sezione intera
router.delete('/coro/:coroId/tipo/:tipo', auth, roles('admin', 'direttore', 'responsabile'), async (req, res) => {
    try {
        const coriIds = req.utente.cori.map(c => c._id.toString());
        if (!coriIds.includes(req.params.coroId)) {
            return res.status(403).json({ message: 'Non puoi gestire questo coro' });
        }

        // Soft delete: non cancelliamo più, segniamo tutti come non attivi
        await CantoSettimana.updateMany(
            { coro: req.params.coroId, tipo: req.params.tipo },
            { $set: { attivo: false } }
        );

        res.json({ message: 'Sezione svuotata' });
    } catch (err) {
        res.status(500).json({ message: 'Errore del server' });
    }
});

module.exports = router;
